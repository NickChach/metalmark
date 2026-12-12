import type { ComparisonResponse } from "../../../src/dashboard/reports.ts";

const call = {
  from: "compute", to: "cost", kind: "CALLS" as const,
  evidence: [{ file: "compute.ts", line: 5, column: 8 }, { file: "compute.ts", line: 7, column: 8 }],
};
const ref = {
  from: "compute", to: "cost", kind: "REFERENCES" as const,
  evidence: [{ file: "compute.ts", line: 9, column: 14 }],
};
const renderCall = {
  from: "render", to: "compute", kind: "CALLS" as const, evidence: [{ file: "view.ts", line: 12, column: 10 }],
};
const independentCall = {
  from: "charge", to: "cost", kind: "CALLS" as const, evidence: [{ file: "charge.ts", line: 2, column: 8 }],
};

// Independent input for the packed dashboard's Changes view.
export function fixtureComparison(wide: boolean): ComparisonResponse {
  const callers = Array.from({ length: 12 }, (_, i) => ({ ...independentCall, from: "caller" + i }));
  const edges = wide ? callers : [call, ref, renderCall, independentCall];
  const paths = wide ? callers.map(edge => [edge]) : [
    [{ ...call, parallelEdges: [ref] }], [independentCall], [renderCall, { ...call, parallelEdges: [ref] }],
  ];
  return {
    repository: "fixture",
    comparison: { base: "HEAD", head: "WORKTREE" },
    diagnostics: { baseline: [], head: [] },
    symbols: ["cost", ...paths.map(path => path[0].from)].map(id => ({ id, name: id })),
    changes: [{
      id: "cost", name: "cost", kind: "function", file: "cost.ts", status: "modified", line: 3, column: 1,
      edges, cycles: [],
      dependents: paths.map(path => ({
        id: path[0].from, distance: path.length, head: { path, distance: path.length },
      })),
    }],
    files: [{
      path: "cost.ts",
      diff: [{ kind: "deletion", line: 3, text: "return 10;" }, { kind: "addition", line: 3, text: "return 15;" }],
    }],
  };
}
