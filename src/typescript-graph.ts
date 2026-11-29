import { buildDependencyGraph } from "./dependency-graph.ts";
import { collectTypeScriptCalls } from "./typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./typescript-declarations.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import { collectTypeScriptTypeRelationships } from "./typescript-type-dependencies.ts";

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(context: TypeScriptProjectContext) {
  const index = indexTypeScriptDeclarations(context);
  const { checker } = context.project;
  const calls = collectTypeScriptCalls(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index);
  return { configPath: context.configPath, ...buildDependencyGraph(index.symbols, [...calls, ...typeRelationships]) };
}

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, collectTypeScriptGraph);
}
