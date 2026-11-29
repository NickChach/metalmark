import { buildDependencyGraph } from "./dependency-graph.ts";
import { collectTypeScriptCalls } from "./typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./typescript-declarations.ts";
import { collectTypeScriptImports } from "./typescript-imports.ts";
import { collectTypeScriptRenderRelationships } from "./typescript-jsx-dependencies.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import { collectTypeScriptTests } from "./typescript-tests.ts";
import { collectTypeScriptTypeRelationships } from "./typescript-type-dependencies.ts";
import { collectTypeScriptValueRelationships } from "./typescript-value-dependencies.ts";

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(context: TypeScriptProjectContext) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const calls = collectTypeScriptCalls(checker, index);
  const imports = collectTypeScriptImports(context, index);
  const renderRelationships = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index);
  const values = collectTypeScriptValueRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const moduleNodes = new Map([...imports.nodes, ...tests.nodes, ...values.nodes].map(node => [node.id, node]));
  const graph = buildDependencyGraph([...index.symbols, ...moduleNodes.values()], [
    ...calls, ...imports.relationships, ...renderRelationships, ...typeRelationships, ...values.relationships,
    ...tests.relationships,
  ]);
  return { configPath: context.configPath, ...graph };
}

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, collectTypeScriptGraph);
}
