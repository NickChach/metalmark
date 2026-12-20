import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";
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

test("git / redirecting an import changes its consumer and preserves reverse impact", () => {
  using dir = createTempDirectory("phase-iii-import");
  const source = [
    'import { rate } from "./a";',
    "export function net() { return rate(); }",
    "export function total() { return net(); }",
    "export function invoice() { return total(); }",
    "export function fixed() { return 1; }",
  ].join("\n");
  project(dir.path, {
    "prices.ts": source,
    "a.ts": "export function rate() { return 1; }",
    "b.ts": "export function rate() { return 2; }",
  });
  commitBaseline(dir.path);
  edit(dir.path, source.replace("./a", "./b"));
  const actual = changes(dir.path);
  expectSymbols(actual, [["net", "modified"]]);
  assert.deepEqual(actual[0].dependents.map(({ id, distance }) => [id, distance]), [[fn("total"), 1], [fn("invoice"), 2]]);
  edit(dir.path, source.replace("import { rate }", "import {  rate  }"));
  expectSymbols(changes(dir.path), []);
});

test("git / swapping two imported targets changes their shared caller", () => {
  using dir = createTempDirectory("phase-iii-swap");
  const source = 'import { a as first, b as second } from "./rates";\nexport function net() { return first() - second(); }';
  project(dir.path, {
    "prices.ts": source,
    "rates.ts": "export function a() { return 1; } export function b() { return 2; }",
  });
  commitBaseline(dir.path);
  edit(dir.path, source.replace("a as first, b as second", "b as first, a as second"));
  expectSymbols(changes(dir.path), [["net", "modified"]]);
});

test("git / whitespace and ordinary comments inside declarations do not change impact", () => {
  using dir = createTempDirectory("phase-iii-trivia");
  project(dir.path, { "prices.ts": prices + "export const x = net(), y = tax();" });
  commitBaseline(dir.path);
  edit(dir.path, prices.replace("return 10;", "  return   10;")
    .replace("return 20;", "/* cents */ return 20;")
    .replace("return net() + tax()", "// sum\n return net() +\n  tax()")
    + "export /* shared */ const x = net( ), y = /* rate */ tax();");
  expectSymbols(changes(dir.path), []);
});

test("git / JSX comments are ignored while rendered spaces remain significant", () => {
  using dir = createTempDirectory("phase-iii-jsx");
  const source = [
    "export function Heading() { return <>Title</>; }",
    "export function Label() { return <>Net price</>; }",
  ].join("\n");
  writeTypeScriptProject(dir.path, { compilerOptions: { jsx: "preserve", types: [] } }, { "view.tsx": source });
  commitBaseline(dir.path);
  writeFileSync(join(dir.path, "view.tsx"), source.replace("Title", "{/* heading */}Title").replace("Net price", "Net  price"));
  assert.deepEqual(changes(dir.path).map(c => [c.id, c.status]), [["function:view.tsx#Label", "modified"]]);
});

test("git / comments and line breaks can change suppression coverage without changing directive text", () => {
  using dir = createTempDirectory("phase-iii-suppression");
  const source = [
    "export function checked() {\n  // @ts-ignore\n  return 42 + true;\n}",
    "export function retained() {\n  // @ts-expect-error\n  return 43 + true;\n}",
    'export function wrapped() {\n  // @ts-expect-error\n  const count: number = "x";\n  return count;\n}',
  ].join("\n");
  project(dir.path, { "prices.ts": source });
  commitBaseline(dir.path);
  edit(dir.path, source.replace("return 42", "/* note */\n  return 42")
    .replace("return 43", "\n  // note\n  return 43").replace("const count", "const\n    count"));
  const { changes, diagnostics } = command(dir.path, "diff");
  assert.deepEqual(diagnostics.baseline, []);
  assert.deepEqual(diagnostics.head.map((d: { code: string }) => d.code).sort(), ["TS2322", "TS2365", "TS2578"]);
  assert.deepEqual(changes.map((c: Change) => [c.id, c.status]), [
    [fn("checked"), "modified"], [fn("wrapped"), "modified"],
  ]);
});

test("git / syntax boundaries, literals, directives and binding keywords remain significant", () => {
  using dir = createTempDirectory("phase-iii-syntax");
  const source = [
    'export function label() { return "a b"; }',
    "export function pattern() { return /a b/; }",
    "export function template(n: number) { return `a${n} b`; }",
    "export function value() { return 10; }",
    "export function checked() {\n  // @ts-ignore\n  return missing;\n}",
    "export const x = 1, y = 2;",
    "export const z = 3, w = 4;",
  ].join("\n");
  project(dir.path, { "prices.ts": source });
  commitBaseline(dir.path);
  edit(dir.path, source.replaceAll("a b", "a  b").replace("} b", "}  b")
    .replace("return 10", "return\n10").replace("// @ts-ignore", "// explanation")
    .replace("const x", "let x").replace("w = 4", "w = 5"));
  const actual = changes(dir.path);
  assert.deepEqual(actual.map(c => c.id).sort(), [
    ...["label", "pattern", "template", "value", "checked"].map(fn),
    ...["x", "y", "w"].map(name => "variable:prices.ts#" + name),
  ].sort());
});
