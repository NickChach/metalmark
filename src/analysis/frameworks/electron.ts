import { SpanMapFidelity } from "typescript/ast";
import type { MappedSource, TypeScriptProjectContext } from "../../project/compiler.ts";
import { collectElectronIpc } from "../relationships/electron-ipc.ts";
import type { CompilerRelationship } from "../relationships/file-relationships.ts";
import type { HandlerNode, ModuleNode, RelationshipInputs } from "../relationships/relationship-inputs.ts";
import { originalReference, originalSite } from "../source-mapping/source-locations.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";

interface CollectorResult {
  nodes: Iterable<ModuleNode>;
  relationships: readonly CompilerRelationship[];
}

type CollectedRelationships = { calls: readonly CompilerRelationship[] } | { collectors: readonly CollectorResult[] };

/** Calls need handler ownership and identities, but only the graph emits IPC edges. */
export function withIpcOwnership(
  context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex, input: CollectedRelationships,
): RelationshipInputs {
  const { program, checker } = context.project;
  const ipc = collectElectronIpc(program, checker, index);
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

/** Assign identities in authored order. Supplemental projections may reorder or repeat registrations. */
export function relocateIpcHandlers(
  nodes: readonly { node: ModuleNode; mapping: MappedSource }[],
  relocateHandler: RelationshipInputs["relocateHandler"],
  relocated: Map<string, string | undefined>,
) {
  const handlers: { node: HandlerNode; mapping: MappedSource; pos: number }[] = [];
  for (const { node, mapping } of nodes) {
    if (node.kind !== "ipc-handler") continue;
    const original = originalReference(mapping, node);
    if (original?.fidelity !== SpanMapFidelity.Exact) {
      relocated.set(node.id, undefined);
      continue;
    }
    handlers.push({ node, mapping, pos: original.range.pos });
  }
  return handlers.sort((a, b) => a.pos - b.pos).map(({ node, mapping, pos }) => {
    const id = relocateHandler(node.id, mapping.file, pos);
    relocated.set(node.id, id);
    return { ...originalSite(mapping, node, pos), id };
  });
}
