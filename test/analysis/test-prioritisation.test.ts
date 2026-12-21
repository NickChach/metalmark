import { expect, test } from "vitest";
import { prioritiseTests } from "../../src/analysis/test-prioritisation.ts";
import { buildDependencyGraph, type DependencyKind } from "../../src/graph/dependency-graph.ts";
import { score } from "../benchmarks/accuracy.ts";

function graph(rows: [string, DependencyKind, string][]) {
  const ids = new Set(rows.flatMap(([from, , to]) => [from, to]));
  return buildDependencyGraph(Array.from(ids, id => ({ id })), rows.map(([from, kind, to], i) => ({
    from, kind, to, evidence: { file: from, line: i + 1, column: 1 },
  })));
}

test("ranking preserves path evidence for cycles, equal routes and parallel edges", () => {
  const dependencies = graph([
    ["a", "CALLS", "target"], ["a", "READS", "target"], ["b", "CALLS", "target"],
    ["outer", "CALLS", "b"], ["outer", "CALLS", "a"], ["target", "CALLS", "outer"],
    ["cart.test.ts", "TESTS", "outer"], ["cart.test.ts", "CALLS", "target"],
  ]);
  const [file] = prioritiseTests(["target", "outer"], [{ graph: dependencies }]);
  expect(file.file).toBe("cart.test.ts");
  expect(file.distance).toBe(1);
  expect(file.reasons.map(reason => [reason.targetId, reason.distance])).toEqual([["outer", 1], ["target", 3]]);
  const path = file.reasons[1].path;
  expect(path.map(edge => edge.to)).toEqual(["outer", "a", "target"]);
  expect(path[2].parallelEdges?.map(edge => edge.kind)).toEqual(["READS"]);
});

test("ranking takes the shortest snapshot for each target and prefers head evidence for ties", () => {
  const before = graph([
    ["case", "TESTS", "a"], ["case", "TESTS", "b"], ["case", "TESTS", "helper"], ["helper", "CALLS", "c"],
  ]);
  const after = graph([
    ["case", "TESTS", "helper"], ["helper", "CALLS", "a"], ["case", "TESTS", "b"], ["case", "TESTS", "c"],
  ]);
  const snapshots = [{ snapshot: "head", graph: after }, { snapshot: "baseline", graph: before }] as const;
  const [file] = prioritiseTests(["c", "a", "b"], snapshots);
  expect(prioritiseTests(["c", "a", "b"], [...snapshots].reverse())).toEqual([file]);
  expect(file.reasons.map(r => [r.targetId, r.snapshot, r.distance])).toEqual([
    ["a", "baseline", 1], ["b", "head", 1], ["c", "head", 1],
  ]);
});

test("a recognised entry point can reach types and properties but test edges cannot chain through another test", () => {
  const dependencies = graph([
    ["entry.test.ts", "TESTS", "view"], ["view", "RENDERS", "card"], ["card", "READS", "options"],
    ["options", "TYPE_DEPENDS_ON", "type"], ["other.test.ts", "TESTS", "entry.test.ts"],
  ]);
  const files = prioritiseTests(["type"], [{ graph: dependencies }]);
  expect(files.map(t => [t.file, t.distance])).toEqual([["entry.test.ts", 4]]);
});

test("accuracy scores flag both omissions and unrelated suggestions", () => {
  expect(score("control", ["a", "b", "c"], ["b", "other"])).toMatchObject({
    passed: false, correct: 1, precision: 0.5, recall: 1 / 3, missed: ["a", "c"], unexpected: ["other"],
  });
  expect(score("no suggestions", ["case"], [])).toMatchObject({ passed: false, precision: null, recall: 0 });
});
