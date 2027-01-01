import type { DependencyRelationship } from "../../graph.ts";
import type { TypeScriptProjectContext } from "../../project/compiler.ts";
import { collectTypeScriptCalls } from "../relationships/calls/typescript-calls.ts";
import { collectTypeScriptImports } from "../relationships/imports/typescript-imports.ts";
import { collectTypeScriptTypeRelationships } from "../relationships/types/typescript-type-dependencies.ts";
import { collectTypeScriptRenderRelationships } from "../relationships/typescript-jsx-dependencies.ts";
import { collectTypeScriptTests } from "../relationships/typescript-tests.ts";
import { collectTypeScriptValueRelationships } from "../relationships/values/typescript-value-dependencies.ts";
import { withIpcOwnership } from "../frameworks/electron.ts";
import { projectRelationships } from "../source-mapping/relationship-projection.ts";
import { indexTypeScriptDeclarations, type SourceDeclarations } from "../symbols/typescript-declaration-index.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, isValueTypeDependencySource, type ReportedSymbol,
} from "../symbols/typescript-inferred-types.ts";
import { collectParameterSignatures } from "../symbols/typescript-parameters.ts";
import type { UnresolvedRelationship } from "./unresolved.ts";
import { declarationSyntax } from "../syntax/declaration-syntax.ts";

export interface GraphOptions {
  includeUnresolved?: boolean;
  includeParameterSignatures?: boolean;
  includeInferredTypes?: boolean;
  includeDeclarationTexts?: boolean;
}

export function collectGraphInputs(
  context: TypeScriptProjectContext,
  { includeParameterSignatures = true, includeInferredTypes = true, includeUnresolved = false, includeDeclarationTexts = false }: GraphOptions,
) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const inferredTypes = collectInferredSymbolTypes(
    checker, index, includeInferredTypes ? undefined : isValueTypeDependencySource,
  );
  const symbols: readonly ReportedSymbol[] = includeInferredTypes
    ? formatInferredSymbolTypes(checker, index, inferredTypes)
    : index.symbols;
  const imports = collectTypeScriptImports(context, index, includeUnresolved);
  const calls = collectTypeScriptCalls(context, index, {
    includeCallTypes: true, includeUnresolved, loaders: imports.loaders,
  });
  const unresolved: UnresolvedRelationship[] | undefined = calls.unresolvedCalls && [
    ...imports.unresolved, ...calls.unresolvedCalls.map(site => ({ kind: "CALLS" as const, ...site })),
  ];
  const renders = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index, inferredTypes);
  const values = collectTypeScriptValueRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const inputs = withIpcOwnership(context, index, {
    collectors: [calls, imports, renders, typeRelationships, values, tests],
  });
  const parameterSignatures = includeParameterSignatures ? collectParameterSignatures(checker, index) : undefined;
  const declarationTexts = includeDeclarationTexts ? collectDeclarationTexts(index, inputs.relationships) : undefined;
  return { symbols, unresolved, callImplementations: calls.callImplementations, ...inputs, parameterSignatures, declarationTexts };
}

/** IPC ownership and declaration syntax must both finish using compiler coordinates before projection. */
export function originalGraphInputs(context: TypeScriptProjectContext, inputs: ReturnType<typeof collectGraphInputs>) {
  const projection = projectRelationships(context, inputs);
  if (!projection) return { ...inputs, diagnostics: [] };
  const { symbols, relocateHandler, parameterSignatures, declarationTexts } = inputs;
  const { declarations, moduleNodes, relationships } = projection;
  return {
    symbols: declarations.symbols(symbols),
    callImplementations: inputs.callImplementations && projection.implementations(inputs.callImplementations),
    unresolved: inputs.unresolved && projection.unresolvedCalls(inputs.unresolved).map((site): UnresolvedRelationship => {
      if (!("kind" in site)) return { ...site, kind: "CALLS" };
      return { ...site, from: site.from && declarations.publicId(site.from) };
    }).concat(projection.unresolvedImports),
    diagnostics: projection.diagnostics ?? [],
    moduleNodes, relationships,
    relocateHandler,
    parameterSignatures: parameterSignatures && declarations.signatures(parameterSignatures),
    declarationTexts: declarationTexts && declarations.texts(declarationTexts),
  };
}

function collectDeclarationTexts(
  index: ReturnType<typeof indexTypeScriptDeclarations>, relationships: readonly DependencyRelationship[],
) {
  const owners = new Map<string, SourceDeclarations>();
  for (const entry of index.sourceFiles()) {
    for (const { symbol } of entry.symbolDeclarations) owners.set(symbol.id, entry);
  }
  const sites = new Map<string, Map<number, number>>();
  for (const { from, evidence: { file, line, column } } of relationships) {
    const owner = owners.get(from);
    if (owner?.file !== file) continue;
    const offset = owner.source.getPositionOfLineAndCharacter(line - 1, column - 1);
    const counts = sites.get(from) ?? new Map<number, number>();
    counts.set(offset, (counts.get(offset) ?? 0) + 1);
    sites.set(from, counts);
  }

  const declarations = new Map<string, string[]>();
  for (const { source, symbolDeclarations } of index.sourceFiles()) {
    for (const { symbol, node } of symbolDeclarations) {
      const text = declarationSyntax(source, node, sites.get(symbol.id));
      const texts = declarations.get(symbol.id);
      if (texts) texts.push(text);
      else declarations.set(symbol.id, [text]);
    }
  }
  return declarations;
}
