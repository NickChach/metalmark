import type { DependencyKind } from "./dependency-graph.ts";
import { traceDependents, type ImpactPathEdge, type IncomingGraph, type ReachedDependent } from "./dependency-reachability.ts";

interface ImpactOptions {
  edgeKinds?: ReadonlySet<DependencyKind>;
  includePaths?: boolean;
}

interface ImpactDependent {
  id: string;
  distance: number;
  targetId: string;
  path?: ImpactPathEdge[];
}

interface ImpactReport<Dependent extends ImpactDependent> {
  targetIds: string[];
  dependents: Dependent[];
}

export class UnknownSymbolIdError extends Error {
  readonly id: string;

  constructor(id: string) {
    super(`Unknown symbol ID ${id}.`);
    this.name = "UnknownSymbolIdError";
    this.id = id;
  }
}

function validateTargets(
  { incoming }: IncomingGraph,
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
  return targetIds;
}

function collectDependents(
  graph: IncomingGraph,
  targetIds: readonly string[],
  maxDepth: number | undefined,
  { edgeKinds, includePaths = true }: ImpactOptions,
  exclude?: ReadonlySet<string>,
): ImpactDependent[] {
  const reached = traceDependents(graph, targetIds, maxDepth, edgeKinds, includePaths);
  const dependents: ImpactDependent[] = [];
  for (const step of reached.values()) {
    const { id, distance, targetId } = step;
    if (exclude?.has(id)) continue;
    const dependent: ImpactDependent = { id, distance, targetId };
    if (includePaths) {
      const path: ImpactPathEdge[] = [];
      for (let current: ReachedDependent | undefined = step; current; current = reached.get(current.edge.to)) {
        path.push(current.edge);
      }
      dependent.path = path;
    }
    dependents.push(dependent);
  }
  return dependents;
}

export function findDependents(
  graph: IncomingGraph,
  requestedIds: readonly string[],
  maxDepth?: number,
  options?: ImpactOptions & { includePaths?: true },
): ImpactReport<ImpactDependent & { path: ImpactPathEdge[] }>;
export function findDependents(
  graph: IncomingGraph,
  requestedIds: readonly string[],
  maxDepth: number | undefined,
  options: ImpactOptions,
): ImpactReport<ImpactDependent>;
export function findDependents(
  graph: IncomingGraph,
  requestedIds: readonly string[],
  maxDepth?: number,
  options: ImpactOptions = {},
): ImpactReport<ImpactDependent> {
  const targetIds = validateTargets(graph, requestedIds, maxDepth);
  return { targetIds, dependents: collectDependents(graph, targetIds, maxDepth, options) };
}

export function findDependentsByTarget(
  graph: IncomingGraph,
  requestedIds: readonly string[],
  maxDepth?: number,
  options: ImpactOptions = {},
) {
  const targetIds = validateTargets(graph, requestedIds, maxDepth);
  const excluded = new Set(targetIds);
  const byTarget = targetIds.map(targetId => ({
    targetId,
    dependents: collectDependents(graph, [targetId], maxDepth, options, excluded),
  }));
  return { targetIds, byTarget };
}
