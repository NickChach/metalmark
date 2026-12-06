import { expect, test } from "vitest";
import { buildDependencyGraph, type DependencyRelationship } from "../../src/graph/dependency-graph.ts";

test("sorts evidence on a shared edge by file, line, and column", () => {
  const nodes = [{ id: "caller" }, { id: "callee" }];
  const dependency = { from: "caller", kind: "CALLS", to: "callee" } as const;
  const { edges } = buildDependencyGraph(nodes, [
    { ...dependency, evidence: { file: "z.ts", line: 1, column: 1 } },
    { ...dependency, evidence: { file: "a.ts", line: 3, column: 1 } },
    { ...dependency, evidence: { file: "a.ts", line: 2, column: 8 } },
    { ...dependency, evidence: { file: "a.ts", line: 2, column: 4 } },
  ]);

  expect(edges).toEqual([{
    ...dependency,
    evidence: [
      { file: "a.ts", line: 2, column: 4 },
      { file: "a.ts", line: 2, column: 8 },
      { file: "a.ts", line: 3, column: 1 },
      { file: "z.ts", line: 1, column: 1 },
    ],
  }]);
});

test.each(["from", "to"])("rejects a relationship with an unknown %s node", endpoint => {
  const symbols = [{ id: "caller" }, { id: "callee" }];
  const relationship: DependencyRelationship = {
    from: "caller",
    kind: "CALLS",
    to: "callee",
    evidence: { file: "app.ts", line: 2, column: 3 },
    [endpoint]: "missing",
  };
  expect(() => buildDependencyGraph(symbols, [relationship])).toThrow("Unknown dependency graph node missing");
});
