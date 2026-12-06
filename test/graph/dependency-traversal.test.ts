import assert from "node:assert/strict";
import { expect, expectTypeOf, test } from "vitest";
import { buildDependencyGraph, type DependencyRelationship } from "../../src/graph/dependency-graph.ts";
import { findDependents, findDependentsByTarget } from "../../src/graph/dependency-traversal.ts";

const nodes = ["price", "tax", "checkout", "invoice", "entry", "receipt", "isolated"].map(id => ({ id }));
const relationships = [
  ["price", "price"],
  ["price", "entry"],
  ["price", "tax"],
  ["checkout", "price"],
  ["invoice", "price"],
  ["invoice", "tax"],
  ["entry", "invoice"],
  ["entry", "checkout"],
  ["receipt", "invoice"],
  ["receipt", "tax"],
].map<DependencyRelationship>(([from, to], index) => ({
  from,
  kind: "CALLS",
  to,
  evidence: { file: "store.ts", line: index + 1, column: 3 },
}));
const graph = buildDependencyGraph(nodes, relationships);

test("finds minimum distances and returns shortest paths in dependency direction through cycles", () => {
  expectTypeOf(graph.outgoing).not.toExtend<Parameters<typeof findDependents>[0]>();
  const { targetIds, dependents } = findDependents(graph, ["price"]);
  expect(targetIds).toEqual(["price"]);
  expect(dependents.map(({ id, distance }) => [id, distance])).toEqual([
    ["checkout", 1],
    ["invoice", 1],
    ["entry", 2],
    ["receipt", 2],
  ]);
  const entry = dependents.find(({ id }) => id === "entry");
  assert(entry, "Expected entry to be a dependent");
  const { targetId, path } = entry;
  expect(targetId).toBe("price");
  expect(path).toEqual([
    { from: "entry", kind: "CALLS", to: "checkout", evidence: [{ file: "store.ts", line: 8, column: 3 }] },
    { from: "checkout", kind: "CALLS", to: "price", evidence: [{ file: "store.ts", line: 4, column: 3 }] },
  ]);
});

test("reports parallel edges on each selected hop with their own evidence", () => {
  const relationship = (from: string, kind: DependencyRelationship["kind"], to: string, line: number) => ({
    from, kind, to, evidence: { file: "app.tsx", line, column: 5 },
  });
  const renderGraph = buildDependencyGraph(
    ["App", "Sidebar", "Hero", "Home"].map(id => ({ id })),
    [
      relationship("Home", "RENDERS", "Hero", 12),
      relationship("Home", "READS", "Hero", 10),
      relationship("Home", "RENDERS", "Hero", 8),
      relationship("Home", "TYPE_DEPENDS_ON", "Hero", 4),
      relationship("App", "RENDERS", "Home", 20),
      relationship("App", "READS", "Home", 18),
      relationship("App", "RENDERS", "Sidebar", 22),
      relationship("Sidebar", "RENDERS", "Hero", 24),
    ],
  );
  const { dependents } = findDependents(renderGraph, ["Hero"]);
  const home = dependents.find(({ id }) => id === "Home");
  assert(home, "Expected Home to be a dependent");
  expect(home).toEqual({
    id: "Home",
    targetId: "Hero",
    distance: 1,
    path: [{
      from: "Home", kind: "READS", to: "Hero",
      evidence: [{ file: "app.tsx", line: 10, column: 5 }],
      parallelEdges: [
        {
          from: "Home", kind: "RENDERS", to: "Hero",
          evidence: [
            { file: "app.tsx", line: 8, column: 5 },
            { file: "app.tsx", line: 12, column: 5 },
          ],
        },
        {
          from: "Home", kind: "TYPE_DEPENDS_ON", to: "Hero",
          evidence: [{ file: "app.tsx", line: 4, column: 5 }],
        },
      ],
    }],
  });
  expect(dependents.find(({ id }) => id === "App")).toEqual({
    id: "App",
    targetId: "Hero",
    distance: 2,
    path: [{
      from: "App", kind: "READS", to: "Home",
      evidence: [{ file: "app.tsx", line: 18, column: 5 }],
      parallelEdges: [{
        from: "App", kind: "RENDERS", to: "Home",
        evidence: [{ file: "app.tsx", line: 20, column: 5 }],
      }],
    }, ...home.path],
  });
  expect(renderGraph.edges.every(edge => !("parallelEdges" in edge))).toBe(true);

  const { dependents: filtered } = findDependents(renderGraph, ["Hero"], 1, {
    edgeKinds: new Set(["RENDERS", "TYPE_DEPENDS_ON"]),
  });
  expect(filtered.map(({ id }) => id)).toEqual(["Home", "Sidebar"]);
  expect(filtered[0].path).toEqual([{
    ...home.path[0].parallelEdges?.[0],
    parallelEdges: [home.path[0].parallelEdges?.[1]],
  }]);
});

test("finds the shortest available path using only the requested edge kinds", () => {
  const filteredGraph = buildDependencyGraph(nodes, [
    ...relationships,
    { from: "entry", kind: "READS", to: "price", evidence: { file: "store.ts", line: 20, column: 3 } },
  ]);
  const entry = ({ id }: { id: string }) => id === "entry";
  expect(findDependents(filteredGraph, ["price"]).dependents.find(entry)?.distance).toBe(1);
  const { dependents } = findDependents(filteredGraph, ["price"], undefined, { edgeKinds: new Set(["CALLS"]) });
  expect(dependents.find(entry)).toMatchObject({
    distance: 2,
    path: [{ from: "entry", to: "checkout", kind: "CALLS" }, { from: "checkout", to: "price", kind: "CALLS" }],
  });
});

test("reports each target independently, including paths through another selected target", () => {
  const { targetIds, byTarget } = findDependentsByTarget(graph, ["tax", "price", "tax"]);
  expect(targetIds).toEqual(["price", "tax"]);
  expect(byTarget.map(({ targetId }) => targetId)).toEqual(targetIds);
  const [price, tax] = byTarget;
  expect(price.dependents.find(({ id }) => id === "receipt")).toMatchObject({
    distance: 2,
    path: [{ from: "receipt", to: "invoice" }, { from: "invoice", to: "price" }],
  });
  expect(tax.dependents.find(({ id }) => id === "receipt")).toMatchObject({
    distance: 1,
    path: [{ from: "receipt", to: "tax" }],
  });
  expect(tax.dependents.find(({ id }) => id === "checkout")).toMatchObject({
    distance: 2,
    path: [{ from: "checkout", to: "price" }, { from: "price", to: "tax" }],
  });
  expect(tax.dependents.map(({ id }) => id)).not.toContain("price");
});

test("filters edge kinds and omits paths in compact combined and per-target reports", () => {
  const mixedGraph = buildDependencyGraph(nodes, [
    ...relationships,
    { from: "entry", kind: "READS", to: "tax", evidence: { file: "store.ts", line: 20, column: 3 } },
  ]);
  const options = { includePaths: false, edgeKinds: new Set<DependencyRelationship["kind"]>(["CALLS"]) };
  const priceDependents = [
    { id: "checkout", distance: 1, targetId: "price" },
    { id: "invoice", distance: 1, targetId: "price" },
  ];
  expect(findDependents(mixedGraph, ["tax", "price"], 1, options)).toEqual({
    targetIds: ["price", "tax"],
    dependents: [
      ...priceDependents,
      { id: "receipt", distance: 1, targetId: "tax" },
    ],
  });
  expect(findDependentsByTarget(mixedGraph, ["tax", "price"], 1, options)).toEqual({
    targetIds: ["price", "tax"],
    byTarget: [
      { targetId: "price", dependents: priceDependents },
      { targetId: "tax", dependents: [
        { id: "invoice", distance: 1, targetId: "tax" },
        { id: "receipt", distance: 1, targetId: "tax" },
      ] },
    ],
  });
});

test("picks the nearest of multiple targets when both paths are within reach", () => {
  const { dependents } = findDependents(graph, ["price", "tax"]);
  expect(dependents.filter(({ id }) => id === "receipt")).toEqual([{
    id: "receipt",
    distance: 1,
    targetId: "tax",
    path: [{
      from: "receipt",
      kind: "CALLS",
      to: "tax",
      evidence: [{ file: "store.ts", line: 10, column: 3 }],
    }],
  }]);
});

test("combines targets and applies the inclusive depth boundary", () => {
  const { targetIds, dependents } = findDependents(graph, ["tax", "price", "tax"], 1);
  expect(targetIds).toEqual(["price", "tax"]);
  expect(dependents.map(({ id, distance, targetId }) => [id, distance, targetId])).toEqual([
    ["checkout", 1, "price"],
    ["invoice", 1, "price"],
    ["receipt", 1, "tax"],
  ]);
  expect(findDependents(graph, ["price"], 0).dependents).toEqual([]);
  expect(findDependents(graph, ["isolated"]).dependents).toEqual([]);
});

test("rejects unknown targets and invalid depth limits", () => {
  expect(() => findDependents(graph, ["price", "missing"])).toThrow(/^Unknown symbol ID missing\.$/u);
  expect(() => findDependents(graph, [])).toThrow("At least one symbol ID is required");
  expect(() => findDependents(graph, ["price"], -1)).toThrow("Maximum depth");
  expect(() => findDependents(graph, ["price"], 1.5)).toThrow("Maximum depth");
});
