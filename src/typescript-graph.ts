import { buildDependencyGraph } from "./dependency-graph.ts";
import { collectTypeScriptCalls } from "./typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./typescript-declarations.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import { collectTypeScriptTypeRelationships } from "./typescript-type-dependencies.ts";
import { collectTypeScriptVariableRelationships } from "./typescript-variable-dependencies.ts";

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(context: TypeScriptProjectContext) {
  const index = indexTypeScriptDeclarations(context);
  const { checker } = context.project;
  const calls = collectTypeScriptCalls(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index);
  const variableRelationships = collectTypeScriptVariableRelationships(checker, index);
  const graph = buildDependencyGraph(index.symbols, [...calls, ...typeRelationships, ...variableRelationships]);
  return { configPath: context.configPath, ...graph };
}

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, collectTypeScriptGraph);
}
