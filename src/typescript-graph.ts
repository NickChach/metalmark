import { buildDependencyGraph } from "./dependency-graph.ts";
import { collectTypeScriptCalls } from "./typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./typescript-declaration-index.ts";
import { collectTypeScriptImports } from "./typescript-imports.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, type ReportedSymbol,
} from "./typescript-inferred-types.ts";
import { collectTypeScriptRenderRelationships } from "./typescript-jsx-dependencies.ts";
import { collectParameterSignatures } from "./typescript-parameters.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import { collectTypeScriptTests } from "./typescript-tests.ts";
import { collectTypeScriptTypeRelationships } from "./typescript-type-dependencies.ts";
import { collectTypeScriptValueRelationships } from "./typescript-value-dependencies.ts";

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
  const inferredTypes = collectInferredSymbolTypes(checker, index);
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
