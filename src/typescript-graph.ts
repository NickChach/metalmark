import { buildDependencyGraph } from "./dependency-graph.ts";
import { collectTypeScriptCalls, collectTypeScriptFunctionAliases } from "./typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./typescript-declarations.ts";
import { collectTypeScriptRenderRelationships } from "./typescript-jsx-dependencies.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import { collectTypeScriptTypeRelationships } from "./typescript-type-dependencies.ts";
import { collectTypeScriptVariableRelationships } from "./typescript-variable-dependencies.ts";

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(context: TypeScriptProjectContext) {
  const index = indexTypeScriptDeclarations(context);
  const { checker } = context.project;
  const calls = collectTypeScriptCalls(checker, index);
  const functionAliases = collectTypeScriptFunctionAliases(checker, index);
  const renderRelationships = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index);
  const variableRelationships = collectTypeScriptVariableRelationships(checker, index);
  const graph = buildDependencyGraph(index.symbols, [
    ...calls, ...functionAliases, ...renderRelationships, ...typeRelationships, ...variableRelationships,
  ]);
  return { configPath: context.configPath, ...graph };
}

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, collectTypeScriptGraph);
}
