import assert from "node:assert/strict";
import { test } from "node:test";
import { commit, commitBaseline, createTempDirectory, invoke, project, report, writeFixtureFiles } from "./project.ts";

interface Exposure {
  id: string;
  direct: number;
  indirect: number;
  centrality: number;
  changeFrequency: number | null;
  coverage: number | null;
  score: number;
}

const id = (name: string) => "function:lib.ts#" + name;
const source = [
  "export function core() { return 1; }",
  "export function left() { return core() + core(); }",
  "export function right() { return core(); }",
  "export function top() { return left() + right(); }",
  "export function alone() { return 0; }",
].join("\n");

function exposure(dir: string, ...args: string[]) {
  const { symbols } = report<{ symbols: Exposure[] }>(dir, "-exposure", ...args);
  for (const { score } of symbols) assert.ok(Number.isFinite(score) && score >= 0 && score <= 1);
  return symbols;
}

function close(actual: number, expected: number) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 0.000001, actual + " differs from " + expected);
}

test("exposure / deduplicates diamonds and explains normalized scores without history or coverage", () => {
  using dir = createTempDirectory("diamond");
  project(dir.path, { "lib.ts": source });
  const rows = exposure(dir.path);
  assert.deepEqual(rows.map(row => [row.id, row.direct, row.indirect]).sort(), [
    [id("core"), 2, 1], [id("left"), 1, 0], [id("right"), 1, 0], [id("top"), 0, 0], [id("alone"), 0, 0],
  ].sort());
  const core = rows.find(row => row.id === id("core"))!;
  assert.equal(core.changeFrequency, null);
  assert.equal(core.coverage, null);
  // Two callers at distance one and one at distance two among four potential dependents.
  close(core.centrality, 2.5 / 4);
  close(core.score, (25 * 0.5 + 25 * 0.25 + 20 * 0.625) / 70);
  assert.equal(rows.find(row => row.id === id("alone"))?.score, 0);
  assert.deepEqual(exposure(dir.path), rows);
});

test("exposure / combines change frequency with measured coverage and distinguishes unknown from zero", () => {
  using dir = createTempDirectory("coverage");
  project(dir.path, { "lib.ts": source });
  commitBaseline(dir.path);
  const edited = source.replace("return 1", "return 2");
  commit(dir.path, "change core", { "lib.ts": edited });
  commit(dir.path, "change alone", { "lib.ts": edited.replace("return 0", "return 4") });
  writeFixtureFiles(dir.path, { "coverage.json": JSON.stringify({ [id("core")]: 0.75, [id("left")]: 0 }) });
  const rows = exposure(dir.path, "-base", "HEAD~2", "-head", "HEAD", "-coverage", "coverage.json");
  const core = rows.find(row => row.id === id("core"))!;
  assert.equal(core.changeFrequency, 0.5);
  assert.equal(core.coverage, 0.75);
  close(core.score, (25 * 0.5 + 25 * 0.25 + 20 * 0.625 + 15 * 0.5 + 15 * 0.25) / 100);
  const left = rows.find(row => row.id === id("left"))!;
  const right = rows.find(row => row.id === id("right"))!;
  assert.equal(left.coverage, 0);
  assert.equal(right.coverage, null);
  assert.equal(right.changeFrequency, 0);
  close(left.score, (25 * 0.25 + 20 * 0.25 + 15) / 100);
  close(right.score, (25 * 0.25 + 20 * 0.25) / 85);
});

test("exposure / excludes self reachability in cycles and handles a singleton denominator", () => {
  using dir = createTempDirectory("recursive");
  project(dir.path, { "lib.ts": "function a(): void { a(); }" });
  const single = exposure(dir.path);
  assert.deepEqual(single.map(s => [s.id, s.direct, s.indirect, s.centrality, s.score]), [[id("a"), 0, 0, 0, 0]]);
  writeFixtureFiles(dir.path, { "lib.ts": "function a(): void { b(); } function b(): void { a(); }" });
  const pair = exposure(dir.path);
  assert.deepEqual(pair.map(s => [s.id, s.direct, s.indirect, s.centrality]).sort(), [
    [id("a"), 1, 0, 1], [id("b"), 1, 0, 1],
  ]);
});

test("exposure / rejects out-of-range coverage instead of publishing a misleading score", () => {
  using dir = createTempDirectory("invalid-coverage");
  project(dir.path, { "lib.ts": source, "coverage.json": JSON.stringify({ [id("core")]: 1.5 }) });
  const rejected = invoke(dir.path, ["-exposure", "-coverage", "coverage.json"], 1);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /coverage/iu);
  assert.match(rejected.stderr, /function:lib\.ts#core/u);
});
