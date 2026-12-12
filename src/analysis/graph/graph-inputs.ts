import { isVariableStatement } from "typescript/ast/is";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import { collectTypeScriptCalls } from "../relationships/calls/typescript-calls.ts";
import { collectElectronIpc } from "../relationships/electron-ipc.ts";
import { collectTypeScriptImports } from "../relationships/imports/typescript-imports.ts";
import { collectTypeScriptTypeRelationships } from "../relationships/types/typescript-type-dependencies.ts";
import { collectTypeScriptRenderRelationships } from "../relationships/typescript-jsx-dependencies.ts";
import { collectTypeScriptTests } from "../relationships/typescript-tests.ts";
import { collectTypeScriptValueRelationships } from "../relationships/values/typescript-value-dependencies.ts";
import { indexTypeScriptDeclarations } from "../symbols/typescript-declaration-index.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, isValueTypeDependencySource, type ReportedSymbol,
} from "../symbols/typescript-inferred-types.ts";
import { collectParameterSignatures } from "../symbols/typescript-parameters.ts";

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
  return {
    symbols, moduleNodes, relationships, relocateHandler: ipc.relocateHandler,
    parameterSignatures: includeParameterSignatures ? collectParameterSignatures(checker, index) : undefined,
    declarationTexts: includeDeclarationTexts ? collectDeclarationTexts(index) : undefined,
  };
}

function collectDeclarationTexts(index: ReturnType<typeof indexTypeScriptDeclarations>) {
  const declarations = new Map<string, string[]>();
  for (const { source, symbolDeclarations } of index.sourceFiles()) {
    for (const { symbol, node } of symbolDeclarations) {
      const statement = node.parent?.parent;
      const prefix = symbol.kind === "variable" && statement && isVariableStatement(statement)
        // Include export and binding keywords without attributing sibling initializers to this variable.
        ? source.text.slice(statement.getStart(source), statement.declarationList.declarations[0].pos).trim()
        : "";
      const text = (prefix + "\n" + node.getText(source)).replaceAll("\r\n", "\n");
      const texts = declarations.get(symbol.id);
      if (texts) texts.push(text);
      else declarations.set(symbol.id, [text]);
    }
  }
  return declarations;
}
