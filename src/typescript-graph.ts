import { dirname } from "node:path";
import { buildDependencyGraph } from "./dependency-graph.ts";
import { collectTypeScriptCalls, collectTypeScriptFunctionAliases } from "./typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./typescript-declarations.ts";
import { collectTypeScriptImports } from "./typescript-imports.ts";
import { collectTypeScriptRenderRelationships } from "./typescript-jsx-dependencies.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import { collectTypeScriptTests } from "./typescript-tests.ts";
import { collectTypeScriptTypeRelationships } from "./typescript-type-dependencies.ts";
import { collectTypeScriptVariableRelationships } from "./typescript-variable-dependencies.ts";

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(context: TypeScriptProjectContext) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const calls = collectTypeScriptCalls(checker, index);
  const functionAliases = collectTypeScriptFunctionAliases(checker, index);
  const imports = collectTypeScriptImports(program, index, dirname(context.configPath));
  const renderRelationships = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index);
  const variableRelationships = collectTypeScriptVariableRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const moduleNodes = new Map([...imports.nodes, ...tests.nodes].map(node => [node.id, node]));
  const graph = buildDependencyGraph([...index.symbols, ...moduleNodes.values()], [
    ...calls, ...functionAliases, ...imports.relationships, ...renderRelationships, ...typeRelationships, ...variableRelationships,
    ...tests.relationships,
  ]);
  return { configPath: context.configPath, ...graph };
}

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, collectTypeScriptGraph);
}
