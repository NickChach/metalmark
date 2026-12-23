import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { sourceMappings } from "../../project/content-mappers/source-mappings.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import { vueRelationships } from "../frameworks/vue/vue-relationships.ts";
import { collectElectronIpc } from "../relationships/electron-ipc.ts";
import type { CompilerRelationship } from "../relationships/file-relationships.ts";
import { indexTypeScriptDeclarations } from "../symbols/typescript-declaration-index.ts";
import { mappedDeclarations } from "./mapped-declarations.ts";
import { mappedDependencies, mappedUnresolvedCalls, type ModuleNode, type RelationshipInputs } from "./mapped-relationships.ts";
import type { CompilerSite } from "./source-locations.ts";

interface CollectorResult {
  nodes: Iterable<ModuleNode>;
  relationships: readonly CompilerRelationship[];
}

type CollectedRelationships = { calls: readonly CompilerRelationship[] } | { collectors: readonly CollectorResult[] };

/** Calls need handler ownership and identities, but only the graph emits IPC edges. */
export function withIpcOwnership(context: TypeScriptProjectContext, input: CollectedRelationships): RelationshipInputs {
  const { program, checker } = context.project;
  const ipc = collectElectronIpc(program, checker, indexTypeScriptDeclarations(context));
  if ("calls" in input) {
    return { moduleNodes: [...ipc.nodes], relationships: ipc.ownership.apply(input.calls), relocateHandler: ipc.relocateHandler };
  }
  const moduleNodes: ModuleNode[] = [];
  const relationships: CompilerRelationship[] = [];
  for (const collector of [...input.collectors, ipc]) {
    for (const node of collector.nodes) moduleNodes.push(node);
    for (const edge of collector.relationships) relationships.push(edge);
  }
  return { moduleNodes, relationships: ipc.ownership.apply(relationships), relocateHandler: ipc.relocateHandler };
}

/** Project only after all consumers of compiler coordinates have finished. */
export function projectRelationships(context: TypeScriptProjectContext, inputs: RelationshipInputs) {
  const sources = sourceMappings(context);
  if (!sources.mapped.size) return;
  const index = indexTypeScriptDeclarations(context);
  const declarations = mappedDeclarations(index, sources);
  const { moduleNodes, relationships, resolvedCalls } = mappedDependencies(inputs, sources, declarations);
  const vue = vueRelationships(context, sources, index, declarations);

  function unresolvedCalls<T extends CompilerSite>(calls: readonly T[]) {
    const mapped = mappedUnresolvedCalls(calls, sources, resolvedCalls);
    return vue ? [...mapped.filter(site => !vue.inTemplate(site)), ...vue.unresolvedCalls] : mapped;
  }

  if (!vue) return { declarations, moduleNodes, relationships, unresolvedCalls };
  // Generic projection drops imports introduced by the mapper, including
  // the rewritten .js import for an authored external TypeScript script.
  if (vue.scriptFiles.size) {
    for (const node of moduleNodes) vue.scriptFiles.delete(node.id);
    moduleNodes.push(...vue.scriptFiles.values());
  }
  // Template syntax supersedes the generated type-checking expressions. An
  // explicit script type may also have been recovered by the generic collector.
  const key = ({ from, kind, to, evidence: { file, line, column } }: DependencyRelationship) =>
    JSON.stringify([from, kind, to, file, line, column]);
  const additions = new Map(vue.relationships.map(edge => [key(edge), edge]));
  const retained = relationships.filter(edge => {
    if (vue.inTemplate(edge.evidence)) return false;
    if (edge.kind === "TYPE_DEPENDS_ON" && sources.mapped.has(edge.evidence.file)) additions.delete(key(edge));
    return true;
  });
  return { declarations, moduleNodes, relationships: [...retained, ...additions.values()], unresolvedCalls, diagnostics: vue.diagnostics };
}
