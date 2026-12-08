import { expect, test } from "vitest";
import { buildDependencyGraph, type DependencyKind, type DependencyRelationship } from "../../../src/graph/dependency-graph.ts";
import { findDependents, findDependentsByTarget } from "../../../src/graph/dependency-traversal.ts";

const ids = ["a", "b", "c"];

function distances(edges: readonly DependencyRelationship[]) {
  // Compute all pairs in dependency direction, independently of the incoming-edge traversal.
  const matrix = ids.map(from => ids.map(to => from === to ? 0
    : edges.some(edge => edge.from === from && edge.to === to) ? 1 : Infinity));
  for (const via of ids.keys()) {
    for (const from of ids.keys()) {
      for (const to of ids.keys()) {
        matrix[from][to] = Math.min(matrix[from][to], matrix[from][via] + matrix[via][to]);
      }
    }
  }
  return matrix;
}

test("matches independent shortest distances for every directed graph on three nodes", () => {
  const possibleEdges: DependencyRelationship[] = ids.flatMap((from, row) => ids.map((to, col) => ({
    from, to, kind: (row + col) % 2 === 0 ? "CALLS" : "READS",
    evidence: { file: "fixture.ts", line: row + 1, column: col + 1 },
  })));
  const nodes = ids.map(id => ({ id }));
  const compare = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id);
  for (let mask = 0; mask < 2 ** possibleEdges.length; mask++) {
    const edges = possibleEdges.filter((_, position) => mask & (1 << position));
    const graph = buildDependencyGraph(nodes, edges);
    for (const edgeKinds of [undefined, new Set<DependencyKind>(["CALLS"]), new Set<DependencyKind>(["READS"])]) {
      const allowedEdges = edgeKinds ? edges.filter(edge => edgeKinds.has(edge.kind)) : edges;
      const costs = distances(allowedEdges);
      for (let selection = 1; selection < 2 ** ids.length; selection++) {
        const targetIds = ids.filter((_, position) => selection & (1 << position));
        for (const limit of [0, 1, 2, undefined]) {
          const label = JSON.stringify({ mask, targetIds, limit, filter: edgeKinds && [...edgeKinds] });
          const expected = (targets: string[]) => ids.flatMap((id, from) => {
            if (targetIds.includes(id)) return [];
            const ranked = targets.map(targetId => ({ id, targetId, distance: costs[from][ids.indexOf(targetId)] }))
              .sort((left, right) => left.distance - right.distance || left.targetId.localeCompare(right.targetId));
            const [best] = ranked;
            return Number.isFinite(best.distance) && best.distance <= (limit ?? Infinity) ? [best] : [];
          });
          const actual = findDependents(graph, [...targetIds].reverse(), limit, { edgeKinds, includePaths: false });
          expect(actual.targetIds, label).toEqual(targetIds);
          expect(actual.dependents.sort(compare), label).toEqual(expected(targetIds));
          const perTarget = findDependentsByTarget(graph, targetIds, limit, { edgeKinds, includePaths: false });
          expect(perTarget.byTarget.map(({ targetId, dependents }) => ({ targetId, dependents: dependents.sort(compare) })), label)
            .toEqual(targetIds.map(targetId => ({ targetId, dependents: expected([targetId]) })));
        }
      }
    }
  }
}, 20_000);
