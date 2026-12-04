import { buildDependencyGraph } from "../graph/dependency-graph.ts";
import { collectTypeScriptCalls } from "./relationships/calls/typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./symbols/typescript-declaration-index.ts";
import { collectTypeScriptImports } from "./relationships/typescript-imports.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, isValueTypeDependencySource, type ReportedSymbol,
} from "./symbols/typescript-inferred-types.ts";
import { collectTypeScriptRenderRelationships } from "./relationships/typescript-jsx-dependencies.ts";
import { collectParameterSignatures } from "./symbols/typescript-parameters.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "../project/typescript-project.ts";
import { collectTypeScriptTests } from "./relationships/typescript-tests.ts";
import { collectTypeScriptTypeRelationships } from "./relationships/types/typescript-type-dependencies.ts";
import { collectTypeScriptValueRelationships } from "./relationships/values/typescript-value-dependencies.ts";

interface GraphOptions {
  includeParameterSignatures?: boolean;
  includeInferredTypes?: boolean;
}

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(
  context: TypeScriptProjectContext,
  { includeParameterSignatures = true, includeInferredTypes = true }: GraphOptions = {},
) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const inferredTypes = collectInferredSymbolTypes(
    checker, index, includeInferredTypes ? undefined : isValueTypeDependencySource,
  );
  const symbols: readonly ReportedSymbol[] = includeInferredTypes
    ? formatInferredSymbolTypes(checker, index.symbols, inferredTypes)
    : index.symbols;
  const calls = collectTypeScriptCalls(checker, index);
  const imports = collectTypeScriptImports(context, index);
  const renderRelationships = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index, inferredTypes);
  const values = collectTypeScriptValueRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const moduleNodes = new Map([...imports.nodes, ...tests.nodes, ...values.nodes].map(node => [node.id, node]));
  const graph = buildDependencyGraph([...symbols, ...moduleNodes.values()], [
    ...calls, ...imports.relationships, ...renderRelationships, ...typeRelationships, ...values.relationships,
    ...tests.relationships,
  ]);
  return {
    configPath: context.configPath,
    ...graph,
    ...(includeParameterSignatures && { parameterSignatures: collectParameterSignatures(checker, index) }),
  };
}

export function buildTypeScriptGraph(
  configFile: string,
  { includeDiagnostics = false, ...options }: GraphOptions & { includeDiagnostics?: boolean } = {},
) {
  return withTypeScriptProject(configFile, context => ({
    ...collectTypeScriptGraph(context, options),
    ...(includeDiagnostics && context.reportMetadata),
  }));
}
