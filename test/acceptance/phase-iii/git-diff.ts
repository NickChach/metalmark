import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { command, commitBaseline, git, project } from "./project.ts";

interface Change {
  id: string;
  status: "added" | "modified" | "deleted";
  dependents: { id: string; distance: number }[];
}

const fn = (name: string) => "function:prices.ts#" + name;
const prices = [
  "export function net() { return 10; }",
  "export function tax() { return 20; }",
  "export function total() { return net() + tax(); }",
  "",
].join("\n");

function repository(dir: string) {
  project(dir, { "prices.ts": prices });
  commitBaseline(dir);
}

function edit(dir: string, source: string) {
  writeFileSync(join(dir, "prices.ts"), source);
}

function checkoutState(dir: string) {
  return [
    git(dir, "rev-parse", "HEAD"), git(dir, "symbolic-ref", "--short", "HEAD"),
    git(dir, "diff", "--cached", "--binary"), git(dir, "diff", "--binary"), git(dir, "status", "--porcelain"),
  ];
}

// The command and its JSON vocabulary are the proposed adapter to the product.
function changes(dir: string, ...args: string[]): Change[] {
  const before = checkoutState(dir);
  const report: { changes: Change[] } = command(dir, "diff", args);
  assert.deepEqual(checkoutState(dir), before, "comparison altered the repository");
  return report.changes;
}

function expectSymbols(actual: Change[], expected: [string, Change["status"]][]) {
  assert.deepEqual(actual.map(c => [c.id, c.status]).sort(), expected.map(([name, status]) => [fn(name), status]).sort());
}

for (const head of ["INDEX", "WORKTREE"]) {
  test("git / HEAD to " + head + " chooses the correct staged and unstaged declarations", () => {
    using dir = createTempDirectory("phase-iii-dirty");
    repository(dir.path);
    const staged = prices.replace("return 10", "return 11");
    edit(dir.path, staged);
    git(dir.path, "add", "prices.ts");
    edit(dir.path, "\n\n" + staged.replace("return 20", "return 22"));
    const actual = changes(dir.path, "--base", "HEAD", "--head", head);
    const expected: [string, Change["status"]][] = [["net", "modified"]];
    if (head === "WORKTREE") expected.push(["tax", "modified"]);
    expectSymbols(actual, expected);
  });
}

test("git / clean tree and a comment-only line shift yield no changed declarations", () => {
  using dir = createTempDirectory("phase-iii-clean");
  repository(dir.path);
  expectSymbols(changes(dir.path, "--base", "HEAD", "--head", "WORKTREE"), []);
  edit(dir.path, "// price calculations\n\n" + prices);
  expectSymbols(changes(dir.path, "--base", "HEAD", "--head", "WORKTREE"), []);
});

test("git / commit against its parent maps added and deleted declarations and baseline callers", () => {
  using dir = createTempDirectory("phase-iii-parent");
  repository(dir.path);
  edit(dir.path, prices.replaceAll("net()", "subtotal()"));
  git(dir.path, "commit", "-qam", "replace net with subtotal");
  edit(dir.path, prices.replace("return 20", "return 99"));
  const actual = changes(dir.path, "--base", "HEAD^", "--head", "HEAD");
  expectSymbols(actual, [["net", "deleted"], ["subtotal", "added"], ["total", "modified"]]);
  for (const name of ["net", "subtotal"]) {
    assert.deepEqual(actual.find(c => c.id === fn(name))?.dependents.map(d => [d.id, d.distance]), [[fn("total"), 1]]);
  }
});

test("git / branch endpoints exclude changes exclusive to the checked-out tree", () => {
  using dir = createTempDirectory("phase-iii-branch");
  repository(dir.path);
  git(dir.path, "switch", "--quiet", "-c", "candidate");
  edit(dir.path, prices.replace("return 10", "return 12"));
  git(dir.path, "commit", "-qam", "change net");
  git(dir.path, "switch", "--quiet", "main");
  edit(dir.path, prices.replace("return 20", "return 25"));
  git(dir.path, "commit", "-qam", "change tax");
  edit(dir.path, prices.replace("return net()", "return 2 * net()"));
  expectSymbols(changes(dir.path, "--base", "main", "--head", "candidate"), [["net", "modified"], ["tax", "modified"]]);
});

test("git / proposed patch is compared to its baseline while a different edit stays on disk", () => {
  using dir = createTempDirectory("phase-iii-patch");
  using patches = createTempDirectory("phase-iii-patches");
  repository(dir.path);
  edit(dir.path, prices.replace("return 10", "return 15"));
  const path = join(patches.path, "proposal.patch");
  writeFileSync(path, git(dir.path, "diff", "--", "prices.ts"));
  edit(dir.path, prices.replace("return 20", "return 23"));
  expectSymbols(changes(dir.path, "--base", "HEAD", "--patch", path), [["net", "modified"]]);
});

test("git / impact includes lost and gained paths from the two graphs", () => {
  using dir = createTempDirectory("phase-iii-snapshots");
  const baseline = [
    "export function value() { return 10; }",
    "export function oldCaller() { return value(); }",
    "export function newCaller() { return 0; }",
    "export function upstream() { return oldCaller(); }",
    "export function unrelated() { return 1; }",
  ].join("\n");
  project(dir.path, { "prices.ts": baseline });
  commitBaseline(dir.path);
  edit(dir.path, baseline.replace("return 10", "return 11").replace("return value()", "return 0")
    .replace("newCaller() { return 0", "newCaller() { return value()"));
  const actual = changes(dir.path, "--base", "HEAD", "--head", "WORKTREE");
  expectSymbols(actual, [["value", "modified"], ["oldCaller", "modified"], ["newCaller", "modified"]]);
  assert.deepEqual(actual.find(c => c.id === fn("value"))?.dependents.map(d => [d.id, d.distance]).sort(), [
    [fn("newCaller"), 1], [fn("oldCaller"), 1], [fn("upstream"), 2],
  ]);
});

test("git / signature-only edit maps to the correct declaration across same-named exports", () => {
  using dir = createTempDirectory("phase-iii-signature");
  const source = "export function amount(n: number) { return n; }";
  project(dir.path, { "prices.ts": source, "other.ts": source });
  commitBaseline(dir.path);
  edit(dir.path, source.replace("n: number", "n: number | string"));
  expectSymbols(changes(dir.path, "--base", "HEAD", "--head", "WORKTREE"), [["amount", "modified"]]);
});
