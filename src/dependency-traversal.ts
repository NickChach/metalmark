import type { DependencyEdge, DependencyGraph } from "./dependency-graph.ts";

interface ReachedDependent {
  id: string;
  distance: number;
  targetId: string;
  edge: DependencyEdge;
}

export class UnknownSymbolIdError extends Error {
  readonly id: string;

  constructor(id: string) {
    super(`Unknown symbol ID ${id}.`);
    this.name = "UnknownSymbolIdError";
    this.id = id;
  }
}

export function findDependents(
  { incoming }: Pick<DependencyGraph<unknown>, "incoming">,
  requestedIds: readonly string[],
  maxDepth?: number,
) {
  if (requestedIds.length === 0) throw new Error("At least one symbol ID is required.");
  if (maxDepth !== undefined && (!Number.isSafeInteger(maxDepth) || maxDepth < 0)) {
    throw new Error("Maximum depth must be a non-negative safe integer.");
  }

  const targetIds = [...new Set(requestedIds)].sort();
  for (const id of targetIds) {
    if (!incoming.has(id)) throw new UnknownSymbolIdError(id);
  }

  const reached = new Map<string, ReachedDependent>();
  const visited = new Set(targetIds);
  const queue = [...targetIds];

  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    const dependent = reached.get(id);
    const distance = dependent?.distance ?? 0;
    if (distance === maxDepth) continue;

    for (const edge of incoming.get(id) ?? []) {
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      reached.set(edge.from, {
        id: edge.from,
        distance: distance + 1,
        targetId: dependent?.targetId ?? id,
        edge,
      });
      queue.push(edge.from);
    }
  }

  const dependents = Array.from(reached.values(), ({ id, distance, targetId }) => {
    const path: DependencyEdge[] = [];
    for (let step = reached.get(id); step; step = reached.get(step.edge.to)) {
      path.push(step.edge);
    }
    return { id, distance, targetId, path };
  });

  return { targetIds, dependents };
}
