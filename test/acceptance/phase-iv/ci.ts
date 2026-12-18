import assert from "node:assert/strict";
import { test } from "node:test";
import { checkout, commit, commitBaseline, createTempDirectory, git, invoke, project, writeFixtureFiles } from "./project.ts";

interface BuildReport {
  changes: { id: string; status: string; dependents: { id: string }[] }[];
  tests: { file: string }[];
  introducedDiagnostics: { file: string; line: number; code: string }[];
  outcome: "pass" | "fail";
}

const price = "export function price() { return 1; }";
const source = {
  "store.ts": price,
  "cart.ts": 'import { price } from "./store";\nexport function total(): number { return price(); }',
  "runner.d.ts": 'declare module "node:test" { export function test(name: string, run: () => void): void; }',
  "cart.test.ts": 'import { test } from "node:test"; import { total } from "./cart"; test("cart", () => total());',
  "old.ts": "export const old: number = 'existing error';",
  "trap.ts": 'throw new Error("application was executed");',
  "package.json": '{"scripts":{"test":"exit 93","build":"exit 94"}}',
};

function ci(dir: string, head: string, status = 0, ...args: string[]) {
  const before = checkout(dir);
  const result = invoke(dir, ["-ci", "-base", "HEAD", "-head", head, ...args], status);
  assert.deepEqual(checkout(dir), before);
  const parsed: BuildReport = JSON.parse(result.stdout);
  assert.equal(parsed.outcome, status === 0 ? "pass" : "fail");
  return parsed;
}

test("ci / reports an empty comparison without failing on existing compiler errors", () => {
  using dir = createTempDirectory("clean-ci");
  project(dir.path, source);
  commitBaseline(dir.path);
  const result = ci(dir.path, "WORKTREE", 0, "-fail-on", "new-errors");
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.tests, []);
  assert.deepEqual(result.introducedDiagnostics, []);
});

test("ci / compares named commits reproducibly with impact and test evidence despite a dirty checkout", () => {
  using dir = createTempDirectory("branch-ci");
  project(dir.path, source);
  commitBaseline(dir.path);
  git(dir.path, "switch", "-qc", "candidate");
  commit(dir.path, "price change", { "store.ts": price.replace("1", "3") });
  git(dir.path, "switch", "-q", "main");
  writeFixtureFiles(dir.path, { "cart.ts": "export function total() { return 42; }" });
  git(dir.path, "add", "cart.ts");
  writeFixtureFiles(dir.path, { "store.ts": "throw new Error('unstaged change');" });
  const result = ci(dir.path, "candidate");
  assert.deepEqual(result.changes.map(c => [c.id, c.status]), [["function:store.ts#price", "modified"]]);
  assert.ok(result.changes[0].dependents.some(d => d.id === "function:cart.ts#total"));
  assert.deepEqual(result.tests.map(t => t.file), ["cart.test.ts"]);
  assert.deepEqual(result.introducedDiagnostics, []);
  assert.deepEqual(ci(dir.path, "candidate"), result);
});

test("ci / emits actionable JSON on policy failure and keeps the default advisory", () => {
  using dir = createTempDirectory("fail-ci");
  project(dir.path, source);
  commitBaseline(dir.path);
  writeFixtureFiles(dir.path, {
    "store.ts": price.replace("1", "'oops'"), "old.ts": "\n" + source["old.ts"],
  });
  const advisory = ci(dir.path, "WORKTREE");
  const failed = ci(dir.path, "WORKTREE", 2, "-fail-on", "new-errors");
  assert.deepEqual(failed.introducedDiagnostics.map(d => [d.file, d.line, d.code]), [["cart.ts", 2, "TS2322"]]);
  assert.deepEqual(advisory.introducedDiagnostics, failed.introducedDiagnostics);
  assert.deepEqual(failed.tests.map(t => t.file), ["cart.test.ts"]);
});

test("ci / invalid revisions are operational errors and cannot masquerade as clean reports", () => {
  using dir = createTempDirectory("invalid-ci");
  project(dir.path, source);
  commitBaseline(dir.path);
  const before = checkout(dir.path);
  const result = invoke(dir.path, ["-ci", "-base", "missing-revision", "-head", "HEAD"], 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /missing-revision/u);
  assert.deepEqual(checkout(dir.path), before);
});
