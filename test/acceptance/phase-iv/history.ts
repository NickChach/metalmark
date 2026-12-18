import assert from "node:assert/strict";
import { test } from "node:test";
import { checkout, commit, commitBaseline, createTempDirectory, git, project, report, writeFixtureFiles } from "./project.ts";

interface History {
  symbols: { id: string; commits: string[]; dependents: number }[];
  coChanges: { files: string[]; commits: string[] }[];
}

const prices = (n: number) => [
  "export function rate() { return " + n + "; }",
  "export function tax() { return " + n + " * 2; }",
  "export function total() { return rate() + rate(); }",
  "export function receipt() { return total(); }",
].join("\n");
const label = (n: number) => "export function rate() { return 'v" + n + "'; }";
const rate = "function:prices.ts#rate";
const tax = "function:prices.ts#tax";
const other = "function:labels.ts#rate";

function history(dir: string) {
  project(dir, { "prices.ts": prices(0), "labels.ts": label(0), "quiet.ts": label(0) });
  commitBaseline(dir);
  const base = git(dir, "rev-parse", "HEAD").trim();
  const first = commit(dir, "both modules", { "prices.ts": prices(1), "labels.ts": label(1) });
  commit(dir, "line shift only", { "prices.ts": "// note\n" + prices(1), "quiet.ts": "\n" + label(0) });
  const second = commit(dir, "both again", { "prices.ts": prices(2), "labels.ts": label(2) });
  const last = commit(dir, "restore price", { "prices.ts": prices(0) });
  return { base, first, second, last };
}

test("history / counts semantic edits and reversions with commit evidence and unique dependents", () => {
  using dir = createTempDirectory("history");
  const { base, first, second, last } = history(dir.path);
  const result = report<History>(dir.path, "-history", "-base", base, "-head", "HEAD");
  assert.deepEqual(result.symbols.map(s => [s.id, s.commits, s.dependents]).sort(), [
    [rate, [first, second, last], 2], [tax, [first, second, last], 0], [other, [first, second], 0],
  ].sort());
});

test("history / counts module pairs once per commit and excludes cosmetic changes", () => {
  using dir = createTempDirectory("pairs");
  const { base, first, second } = history(dir.path);
  const result = report<History>(dir.path, "-history", "-base", base, "-head", "HEAD");
  assert.deepEqual(result.coChanges.map(pair => [pair.files, pair.commits]), [
    [["labels.ts", "prices.ts"], [first, second]],
  ]);
});

test("history / uses only the requested range and leaves staged and unstaged edits intact", () => {
  using dir = createTempDirectory("range");
  const { first, second } = history(dir.path);
  writeFixtureFiles(dir.path, { "quiet.ts": label(9) });
  git(dir.path, "add", "quiet.ts");
  writeFixtureFiles(dir.path, { "quiet.ts": label(10) });
  const before = checkout(dir.path);
  const result = report<History>(dir.path, "-history", "-base", first, "-head", second);
  assert.deepEqual(checkout(dir.path), before);
  assert.deepEqual(result.symbols.map(s => [s.id, s.commits]).sort(), [rate, tax, other].sort().map(id => [id, [second]]));
});

test("history / preserves additions and deletions even when both endpoints lack the symbol", () => {
  using dir = createTempDirectory("ephemeral");
  project(dir.path, { "stable.ts": label(0) });
  commitBaseline(dir.path);
  const add = commit(dir.path, "add", { "temp.ts": label(1) });
  git(dir.path, "rm", "-q", "temp.ts");
  const remove = commit(dir.path, "remove", {});
  const result = report<History>(dir.path, "-history", "-base", "HEAD~2", "-head", "HEAD");
  assert.deepEqual(result.symbols.map(s => [s.id, s.commits]), [["function:temp.ts#rate", [add, remove]]]);
});

test("history / distinguishes frequently changed shared dependencies from equally busy isolated symbols", () => {
  using dir = createTempDirectory("boundaries");
  project(dir.path, {
    "shared/prices.ts": prices(0),
    "api/cart.ts": 'import { rate } from "../shared/prices"; export function cart() { return rate(); }',
    "ui/header.ts": 'import { cart } from "../api/cart"; export function header() { return cart(); }',
  });
  commitBaseline(dir.path);
  const a = commit(dir.path, "first", { "shared/prices.ts": prices(1) });
  const b = commit(dir.path, "second", { "shared/prices.ts": prices(2) });
  const result = report<History>(dir.path, "-history", "-base", "HEAD~2", "-head", "HEAD");
  assert.deepEqual(result.symbols.map(s => [s.id, s.commits, s.dependents]).sort(), [
    ["function:shared/prices.ts#rate", [a, b], 4], ["function:shared/prices.ts#tax", [a, b], 0],
  ]);
  assert.deepEqual(result.coChanges, []);
});
