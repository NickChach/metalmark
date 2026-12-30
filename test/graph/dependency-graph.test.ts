import { expect, test } from "vitest";
import { graphDeltaReport } from "../../src/reporting.ts";
import {
  buildDependencyGraph, graphChanges, type DependencyRelationship,
} from "../../src/graph/dependency-graph.ts";

test("keeps evidence for changed edges internally and ignores location-only changes", () => {
  const nodes = [{ id: "page" }, { id: "format" }];
  const call = { from: "page", kind: "CALLS", to: "format" } as const;
  const reference = { ...call, kind: "REFERENCES" } as const;
  const read = { ...call, kind: "READS" } as const;
  const first = { file: "page.mdx", line: 3, column: 2 };
  const second = { ...first, line: 5 };
  const before = buildDependencyGraph(nodes, [
    { ...call, evidence: first }, { ...call, evidence: second }, { ...read, evidence: first },
  ]);
  const after = buildDependencyGraph(nodes, [{ ...reference, evidence: first }, { ...read, evidence: second }]);

  const changes = graphChanges(before, after);
  expect(changes.removedEdges).toEqual([{ ...call, evidence: [first, second] }]);
  expect(changes.addedEdges).toEqual([{ ...reference, evidence: [first] }]);
  expect(graphDeltaReport(changes)).toEqual({
    addedNodeIds: [], removedNodeIds: [], addedEdges: [reference], removedEdges: [call],
  });
});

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
