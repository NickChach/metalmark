import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { sourceMappings } from "../../project/content-mappers/source-mappings.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import { collectTypeScriptCalls } from "../relationships/calls/typescript-calls.ts";
import { collectElectronIpc } from "../relationships/electron-ipc.ts";
import { collectTypeScriptImports } from "../relationships/imports/typescript-imports.ts";
import { collectTypeScriptTypeRelationships } from "../relationships/types/typescript-type-dependencies.ts";
import { collectTypeScriptRenderRelationships } from "../relationships/typescript-jsx-dependencies.ts";
import { collectTypeScriptTests } from "../relationships/typescript-tests.ts";
import { collectTypeScriptValueRelationships } from "../relationships/values/typescript-value-dependencies.ts";
import { mappedDeclarations } from "../source-mapping/mapped-declarations.ts";
import { mappedDependencies } from "../source-mapping/mapped-relationships.ts";
import { indexTypeScriptDeclarations, type SourceDeclarations } from "../symbols/typescript-declaration-index.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, isValueTypeDependencySource, type ReportedSymbol,
} from "../symbols/typescript-inferred-types.ts";
import { collectParameterSignatures } from "../symbols/typescript-parameters.ts";
import { declarationSyntax } from "../syntax/declaration-syntax.ts";

export interface GraphOptions {
  includeParameterSignatures?: boolean;
  includeInferredTypes?: boolean;
  includeDeclarationTexts?: boolean;
}

export function collectGraphInputs(
  context: TypeScriptProjectContext,
  { includeParameterSignatures = true, includeInferredTypes = true, includeDeclarationTexts = false }: GraphOptions,
) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const inferredTypes = collectInferredSymbolTypes(
    checker, index, includeInferredTypes ? undefined : isValueTypeDependencySource,
  );
  const symbols: readonly ReportedSymbol[] = includeInferredTypes
    ? formatInferredSymbolTypes(checker, index.symbols, inferredTypes)
    : index.symbols;
  const calls = collectTypeScriptCalls(checker, index, { includeCallTypes: true });
  const imports = collectTypeScriptImports(context, index);
  const renders = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index, inferredTypes);
  const values = collectTypeScriptValueRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const ipc = collectElectronIpc(program, checker, index);
  const moduleNodes = [
    ...calls.nodes, ...imports.nodes, ...renders.nodes, ...tests.nodes, ...values.nodes, ...typeRelationships.nodes, ...ipc.nodes,
  ];
  const relationships: readonly DependencyRelationship[] = ipc.ownership.apply([
    ...calls.relationships, ...imports.relationships, ...renders.relationships, ...typeRelationships.relationships, ...values.relationships,
    ...tests.relationships, ...ipc.relationships,
  ]);
  const parameterSignatures = includeParameterSignatures ? collectParameterSignatures(checker, index) : undefined;
  const declarationTexts = includeDeclarationTexts ? collectDeclarationTexts(index, relationships) : undefined;
  return { symbols, moduleNodes, relationships, relocateHandler: ipc.relocateHandler, parameterSignatures, declarationTexts };
}

/** IPC ownership and declaration syntax must both finish using compiler coordinates before projection. */
export function originalGraphInputs(context: TypeScriptProjectContext, inputs: ReturnType<typeof collectGraphInputs>) {
  const sources = sourceMappings(context);
  if (!sources.mapped.size) return inputs;
  const { symbols, relocateHandler, parameterSignatures, declarationTexts } = inputs;
  const declarations = mappedDeclarations(indexTypeScriptDeclarations(context), sources);
  const { moduleNodes, relationships } = mappedDependencies(inputs, sources, declarations);
  return {
    symbols: declarations.symbols(symbols),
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
