import type { DependencyEdge, DependencyGraph, DependencyKind } from "./dependency-graph.ts";

export type IncomingGraph = Pick<DependencyGraph<unknown>, "incoming">;

export interface ImpactPathEdge extends DependencyEdge {
  parallelEdges?: DependencyEdge[];
}

export interface ReachedDependent {
  id: string;
  distance: number;
  targetId: string;
  edge: ImpactPathEdge;
}

export function impactPath(reached: ReadonlyMap<string, ReachedDependent>, from: string) {
  const path: ImpactPathEdge[] = [];
  for (let step = reached.get(from); step; step = reached.get(step.edge.to)) path.push(step.edge);
  return path;
}

/** Record the first shortest route, with any additional evidence for its selected hops. */
export function traceDependents(
  { incoming }: IncomingGraph,
  targetIds: readonly string[],
  maxDepth: number | undefined,
  edgeKinds: ReadonlySet<DependencyKind> | undefined,
  includePaths: boolean,
): ReadonlyMap<string, ReachedDependent> {
  const reached = new Map<string, ReachedDependent>();
  const visited = new Set(targetIds);
  const queue = [...targetIds];

  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    const dependent = reached.get(id);
    const distance = dependent?.distance ?? 0;
    if (distance === maxDepth) continue;

    for (const edge of incoming.get(id) ?? []) {
      if (edgeKinds && !edgeKinds.has(edge.kind)) continue;
      if (visited.has(edge.from)) {
        const reachedFrom = includePaths ? reached.get(edge.from) : undefined;
        // Keep additional evidence for the selected hop without changing the route.
        if (reachedFrom?.edge.to === id) {
          if (reachedFrom.edge.parallelEdges) {
            reachedFrom.edge.parallelEdges.push(edge);
          } else {
            reachedFrom.edge = { ...reachedFrom.edge, parallelEdges: [edge] };
          }
        }
        continue;
      }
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

  return reached;
}
