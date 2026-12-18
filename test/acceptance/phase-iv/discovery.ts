import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import { benchmarkAccuracy } from "../../benchmarks/accuracy.ts";
import { createTempDirectory, project, report } from "./project.ts";

test("frameworks / Vitest each recognises imported aliases and rejects skipped and local lookalikes", () => {
  using dir = createTempDirectory("each");
  project(dir.path, {
    "node_modules/vitest/package.json": '{"name":"vitest","types":"index.d.ts"}',
    "node_modules/vitest/index.d.ts": [
      "type Each = (rows: number[]) => (title: string, callback: (n: number) => void) => void;",
      "export declare const test: { each: Each; skip: { each: Each } };",
    ].join("\n"),
    "lib.ts": "export function run(n: number) { return n; } export function other() {}",
    "lib.test.ts": [
      'import { test as check } from "vitest";',
      'import { run, other } from "./lib";',
      'check.each([1, 2])("runs", n => run(n));',
      'check.skip.each([1])("skip", () => other());',
      'function shadow(check: typeof import("vitest").test) { check.each([1])("local", () => other()); }',
    ].join("\n"),
  });
  const graph = report<GraphReport>(dir.path, "-graph");
  assert.deepEqual(graph.diagnostics ?? [], []);
  assert.deepEqual(graph.edges.filter(e => e.kind === "TESTS"), [{
    from: "file:lib.test.ts", kind: "TESTS", to: "function:lib.ts#run",
    evidence: [{ file: "lib.test.ts", line: 3, column: 33 }],
  }]);
});

test("tests / accuracy matches labelled call sites and controlled failures", () => {
  const { cases } = benchmarkAccuracy();
  assert.equal(cases.length, 4);
  for (const result of cases) {
    assert.deepEqual(result.unexpected, [], result.name);
    assert.deepEqual(result.missed, [], result.name);
    assert.equal(result.precision, 1);
    assert.equal(result.recall, 1);
  }
});
