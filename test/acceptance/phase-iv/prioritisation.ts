import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { DependencyEdge } from "../../../src/graph/dependency-graph.ts";
import { checkout, commit, commitBaseline, createTempDirectory, git, invoke, project, report, writeFixtureFiles } from "./project.ts";

interface Recommendation {
  file: string;
  reasons: { targetId: string; distance: number; path: DependencyEdge[]; snapshot?: "baseline" | "head" }[];
}

interface Recommendations {
  advisory: boolean;
  tests: Recommendation[];
  warnings: string[];
  diagnostics?: { code: string }[];
}

const price = "function:store.ts#price";
const tax = "function:store.ts#tax";
const total = "function:store.ts#total";
const source = [
  "export function price() { return 1; }",
  "export function tax() { return 2; }",
  "export function total() { return price() + tax(); }",
  "export function unused() {}",
].join("\n");
const runner = 'declare module "node:test" { export function test(name: string, run: () => void): void; }';
const testFile = (body: string) => [
  'import { test } from "node:test";',
  'import { price, tax, total, unused } from "./store";',
  'test("cart", () => {',
  "  " + body,
  "});",
].join("\n");

function store(dir: string) {
  project(dir, {
    "runner.d.ts": runner, "store.ts": source,
    "z.test.ts": testFile("price(); price(); tax();"),
    "a.test.ts": testFile("total();"),
    "other.test.ts": testFile("unused();"),
    "helper.ts": "import { price } from './store'; export function preview() { return price(); }",
  });
}

function recommendations(dir: string, ...args: string[]) {
  const result = report<Recommendations>(dir, "-tests", ...args);
  assert.equal(result.advisory, true, "static recommendations must not imply safe exclusion");
  return result;
}

test("tests / existing graph links test files through helpers with source evidence", () => {
  using dir = createTempDirectory("test-graph");
  store(dir.path);
  const result = report<{ dependents: { id: string; distance: number; path: DependencyEdge[] }[]; diagnostics?: unknown[] }>(
    dir.path, "-impact", "-symbol", price, "-edge-kind", "CALLS", "-edge-kind", "TESTS",
  );
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.dependents.filter(d => d.id.endsWith(".test.ts")).map(d => [d.id, d.distance]).sort(),
    [["file:a.test.ts", 2], ["file:z.test.ts", 1]]);
  const path = result.dependents.find(d => d.id === "file:a.test.ts")!.path;
  assert.deepEqual(path.map(hop => [hop.to, hop.evidence[0].line]), [[total, 4], [price, 3]]);
});

test("tests / ranks direct before transitive calls and explains repeated sites and every hop", () => {
  using dir = createTempDirectory("ranking");
  store(dir.path);
  const result = recommendations(dir.path, "-symbol", price);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.tests.map(t => t.file), ["z.test.ts", "a.test.ts"]);
  const reasons = result.tests.flatMap(t => t.reasons);
  assert.deepEqual(reasons.map(r => [r.targetId, r.distance]), [[price, 1], [price, 2]]);
  assert.deepEqual(reasons.map(r => r.path.map(e => [e.from, e.kind, e.to, e.evidence])), [
    [["file:z.test.ts", "TESTS", price, [
      { file: "z.test.ts", line: 4, column: 3 }, { file: "z.test.ts", line: 4, column: 12 },
    ]]],
    [
      ["file:a.test.ts", "TESTS", total, [{ file: "a.test.ts", line: 4, column: 3 }]],
      [total, "CALLS", price, [{ file: "store.ts", line: 3, column: 34 }]],
    ],
  ]);
});

test("tests / merges duplicate targets and ranks ties deterministically without losing reasons", () => {
  using dir = createTempDirectory("multiple");
  store(dir.path);
  writeFixtureFiles(dir.path, { "b.test.ts": testFile("price();") });
  const result = recommendations(dir.path, "-symbol", price, "-symbol", tax, "-symbol", price);
  assert.deepEqual(result.tests.map(t => [t.file, t.reasons.map(r => r.targetId).sort()]), [
    ["b.test.ts", [price]], ["z.test.ts", [price, tax]], ["a.test.ts", [price, tax]],
  ]);
  assert.deepEqual(recommendations(dir.path, "-symbol", tax, "-symbol", price), result);
});

test("tests / separates staged changes from worktree changes and preserves deleted paths", () => {
  using dir = createTempDirectory("removed-test-path");
  store(dir.path);
  commitBaseline(dir.path);
  writeFixtureFiles(dir.path, { "store.ts": source.replace("return 2", "return 3") });
  git(dir.path, "add", "store.ts");
  writeFixtureFiles(dir.path, {
    "store.ts": source.split("\n").slice(1).join("\n").replace("price() + ", ""),
    "z.test.ts": testFile("tax();").replace("price, ", ""),
    "a.test.ts": testFile("total();").replace("price, ", ""),
    "other.test.ts": testFile("unused();").replace("price, ", ""),
    "helper.ts": "export function preview() { return 0; }",
  });
  const staged = recommendations(dir.path, "-base", "HEAD", "-head", "INDEX");
  assert.deepEqual(staged.tests.map(t => [t.file, t.reasons.map(r => r.targetId)]), [
    ["z.test.ts", [tax]], ["a.test.ts", [tax]],
  ]);
  const worktree = recommendations(dir.path, "-base", "HEAD", "-head", "WORKTREE");
  const lost = worktree.tests.flatMap(t => t.reasons.filter(r => r.targetId === price)
    .map(r => [t.file, r.snapshot, r.path.map(edge => edge.to)]));
  assert.deepEqual(lost.sort(), [["a.test.ts", "baseline", [total, price]], ["z.test.ts", "baseline", [price]]]);
  assert.ok(worktree.tests.every(t => t.file !== "other.test.ts"));
});

test("tests / returns advisory empty results and surfaces incomplete project diagnostics", () => {
  using dir = createTempDirectory("no-tests");
  project(dir.path, { "store.ts": source });
  const empty = recommendations(dir.path, "-symbol", price);
  assert.deepEqual(empty.tests, []);
  assert.ok(empty.warnings.some(warning => warning.includes("includes your tests")));
  writeFixtureFiles(dir.path, { "broken.test.ts": 'import { test } from "./missing";' });
  const partial = recommendations(dir.path, "-symbol", price);
  assert.deepEqual(partial.tests, []);
  assert.ok(partial.warnings.some(warning => warning.includes("diagnostics")));
  assert.ok(partial.diagnostics?.some(d => d.code === "TS2307"));
});

test("tests / warns when supported tests exist only in the baseline", () => {
  using dir = createTempDirectory("baseline-only-tests");
  project(dir.path, { "runner.d.ts": runner, "store.ts": source, "price.test.ts": testFile("price();") });
  commitBaseline(dir.path);
  writeFixtureFiles(dir.path, { "store.ts": source.replace("return 1", "return 3") });
  assert.deepEqual(recommendations(dir.path).warnings, []);
  git(dir.path, "rm", "--quiet", "price.test.ts");
  const result = recommendations(dir.path);
  assert.deepEqual(result.tests.map(t => [t.file, t.reasons[0].snapshot]), [["price.test.ts", "baseline"]]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /only in the baseline/iu);
});

test("tests / includes a newly added target and test using only head evidence", () => {
  using dir = createTempDirectory("added-test-path");
  store(dir.path);
  commitBaseline(dir.path);
  writeFixtureFiles(dir.path, {
    "bonus.ts": "export function bonus() { return 3; }",
    "bonus.test.ts": [
      'import { test } from "node:test";',
      'import { bonus } from "./bonus";',
      'test("bonus", () => bonus());',
    ].join("\n"),
  });
  const result = recommendations(dir.path, "-base", "HEAD", "-head", "WORKTREE");
  assert.deepEqual(result.tests.map(t => t.file), ["bonus.test.ts"]);
  const target = "function:bonus.ts#bonus";
  assert.deepEqual(result.tests[0].reasons.map(r => [r.snapshot, r.targetId, r.distance, r.path.map(e => e.to)]),
    [["head", target, 1, [target]]]);
});

test("tests / rejects conflicting modes and unknown targets", () => {
  using dir = createTempDirectory("invalid-tests");
  store(dir.path);
  const errors: [string[], RegExp][] = [
    [["-symbol", price, "-base", "HEAD"], /symbol.*Git/iu],
    [["-symbol", price, "-head", "INDEX"], /symbol.*Git/iu],
    [["-symbol", price, "-patch", "edit.patch"], /symbol.*Git/iu],
    [["-head", "main", "-patch", "edit.patch"], /head.*patch/iu],
    [["-symbol", price, "-symbol", "missing"], /Unknown symbol ID missing/u],
  ];
  for (const [args, message] of errors) {
    const rejected = invoke(dir.path, ["-tests", ...args], 1);
    assert.match(rejected.stderr, message);
    assert.equal(rejected.stdout, "");
  }
});

test("tests / supports Git revisions and isolated patches without changing the checkout", () => {
  using dir = createTempDirectory("test-comparisons");
  using patches = createTempDirectory("test-patch");
  store(dir.path);
  commitBaseline(dir.path);
  assert.deepEqual(recommendations(dir.path).tests, []);
  commit(dir.path, "new price", { "store.ts": source.replace("return 1", "return 3") });
  writeFixtureFiles(dir.path, { "store.ts": source.replace("return 1", "return 3").replace("return 2", "return 4") });
  writeFixtureFiles(patches.path, { "tax.patch": git(dir.path, "diff") });
  writeFixtureFiles(dir.path, { "store.ts": source.replace("return 1", "return 3").replace("unused() {}", "unused() { return 7; }") });
  const before = checkout(dir.path);
  const parent = recommendations(dir.path, "-base", "HEAD^", "-head", "HEAD");
  const proposed = recommendations(dir.path, "-patch", join(patches.path, "tax.patch"));
  const pending = recommendations(dir.path);
  assert.deepEqual(checkout(dir.path), before);
  for (const [result, id] of [[parent, price], [proposed, tax]] as const) {
    assert.deepEqual(result.tests.map(t => [t.file, t.reasons.map(r => [r.snapshot, r.targetId])]), [
      ["z.test.ts", [["head", id]]], ["a.test.ts", [["head", id]]],
    ]);
  }
  assert.deepEqual(pending.tests.map(t => t.file), ["other.test.ts"]);
});

test("tests / detects a local dependency moving between call sites without a change to the caller text", () => {
  using dir = createTempDirectory("call-sites");
  const app = (local: string, builtin: string) => [
    'import { basename as ' + local + ' } from "./custom";',
    'import { basename as ' + builtin + ' } from "node:path";',
    'export function label(s: string) { return first(s) + "|" + second(s); }',
  ].join("\n");
  project(dir.path, {
    "runner.d.ts": runner + '\ndeclare module "node:path" { export function basename(s: string): string; }',
    "custom.ts": "export function basename(s: string) { return s; }",
    "app.ts": app("second", "first"),
    "app.test.ts": [
      'import { test } from "node:test";',
      'import { label } from "./app";',
      'test("label", () => { if (label("a/b") !== "b|a/b") throw Error(); });',
    ].join("\n"),
  });
  commitBaseline(dir.path);
  writeFixtureFiles(dir.path, { "app.ts": app("second", "first").replace("second(s)", "\n /* local */ second(s)") });
  assert.deepEqual(recommendations(dir.path).tests, []);
  writeFixtureFiles(dir.path, { "app.ts": app("first", "second") });
  const diff = report<{ changes: { id: string; status: string }[]; diagnostics: unknown }>(dir.path, "-diff");
  assert.deepEqual(diff.diagnostics, { baseline: [], head: [] });
  const target = "function:app.ts#label";
  assert.deepEqual(diff.changes.map(c => [c.id, c.status]), [[target, "modified"]]);
  const result = recommendations(dir.path);
  assert.deepEqual(result.tests.map(t => [t.file, t.reasons.map(r => [r.targetId, r.distance])]),
    [["app.test.ts", [[target, 1]]]]);
});

test("tests / keeps genuine helper paths when a skipped registration calls the target directly", () => {
  using dir = createTempDirectory("skip");
  project(dir.path, {
    "runner.d.ts": 'declare module "node:test" { interface Test { (title: string, run: () => void): void; skip: Test; } export const test: Test; }',
    "store.ts": source,
    "cart.test.ts": testFile("total();") + '\ntest.skip("ignored", () => price());',
    "skipped.test.ts": testFile("price();").replace('test("cart"', 'test.skip("cart"'),
  });
  const result = recommendations(dir.path, "-symbol", price);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.tests.map(t => [t.file, t.reasons.map(r => r.path.map(e => e.to))]), [
    ["cart.test.ts", [[total, price]]],
  ]);
});
