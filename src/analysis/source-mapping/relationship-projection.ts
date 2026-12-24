import { sourceMappings } from "../../project/content-mappers/source-mappings.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import { reconcileVueRelationships } from "../frameworks/vue/vue-relationships.ts";
import { collectElectronIpc } from "../relationships/electron-ipc.ts";
import type { CompilerRelationship } from "../relationships/file-relationships.ts";
import { indexTypeScriptDeclarations } from "../symbols/typescript-declaration-index.ts";
import { mappedDeclarations } from "./mapped-declarations.ts";
import { mappedDependencies, type ModuleNode, type RelationshipInputs } from "./mapped-relationships.ts";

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
  const projection = mappedDependencies(inputs, sources, declarations);
  return reconcileVueRelationships(context, sources, index, projection);
}
