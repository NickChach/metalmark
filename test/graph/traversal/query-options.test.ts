import { expect, test } from "vitest";
import { type DependencyRelationship } from "../../../src/graph/dependency-graph.ts";
import { findDependents, findDependentsByTarget } from "../../../src/graph/dependency-traversal.ts";
import { buildStoreGraph } from "./store-graph.ts";

test("reports each target independently, including paths through another selected target", () => {
  const { targetIds, byTarget } = findDependentsByTarget(buildStoreGraph(), ["tax", "price", "tax"]);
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
  const mixedGraph = buildStoreGraph([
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
  const { dependents } = findDependents(buildStoreGraph(), ["price", "tax"]);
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
  const graph = buildStoreGraph();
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
  const graph = buildStoreGraph();
  expect(() => findDependents(graph, ["price", "missing"])).toThrow(/^Unknown symbol ID missing\.$/u);
  expect(() => findDependents(graph, [])).toThrow("At least one symbol ID is required");
  expect(() => findDependents(graph, ["price"], -1)).toThrow("Maximum depth");
  expect(() => findDependents(graph, ["price"], 1.5)).toThrow("Maximum depth");
});
