import type { DependencyGraph, DependencyKind } from "./dependency-graph.ts";

export interface DependencyCycle {
  members: string[];
  kinds: DependencyKind[];
}

/** Find strongly connected components, including singleton components with a self-edge. */
export function findDependencyCycles(graph: DependencyGraph<{ id: string }>): DependencyCycle[] {
  // Finish the forward search before traversing the reversed edges in finish order.
  const visited = new Set<string>();
  const finished: string[] = [];
  for (const { id } of graph.nodes) {
    if (visited.has(id)) continue;
    visited.add(id);
    const stack = [{ id, nextEdge: 0 }];
    while (stack.length) {
      const current = stack[stack.length - 1];
      const edge = graph.outgoing.get(current.id)?.[current.nextEdge++];
      if (!edge) {
        finished.push(current.id);
        stack.pop();
      } else if (!visited.has(edge.to)) {
        visited.add(edge.to);
        stack.push({ id: edge.to, nextEdge: 0 });
      }
    }
  }

  const cycles: DependencyCycle[] = [];
  visited.clear();
  for (const id of finished.reverse()) {
    if (visited.has(id)) continue;
    visited.add(id);
    const members = new Set([id]);
    const queue = [id];
    for (let index = 0; index < queue.length; index++) {
      for (const { from } of graph.incoming.get(queue[index]) ?? []) {
        if (visited.has(from)) continue;
        visited.add(from);
        members.add(from);
        queue.push(from);
      }
    }

    const kinds = new Set<DependencyKind>();
    for (const member of members) {
      for (const { to, kind } of graph.outgoing.get(member) ?? []) {
        if (members.has(to)) kinds.add(kind);
      }
    }
    if (kinds.size) cycles.push({ members: [...members].sort(), kinds: [...kinds].sort() });
  }
  return cycles.sort((a, b) => a.members[0].localeCompare(b.members[0]));
}
