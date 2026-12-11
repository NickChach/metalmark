import assert from "node:assert/strict";
import { test } from "node:test";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { command, project } from "./project.ts";

interface Cycle {
  members: string[];
  kinds: string[];
}

function cycles(dir: string, files: Record<string, string>): Cycle[] {
  project(dir, files);
  const report: { cycles: Cycle[] } = command(dir, "cycles");
  return report.cycles.map(({ members, kinds }) => ({
    members: members.sort(), kinds: kinds.sort(),
  })).sort((a, b) => a.members[0].localeCompare(b.members[0]));
}

test("cycles / same-depth edge and diamond can still be acyclic", () => {
  using dir = createTempDirectory("phase-iii-dag");
  assert.deepEqual(cycles(dir.path, { "tree.ts": [
    "function root() {}", "function a() { root(); }", "function b() { root(); a(); }",
    "function c() { a(); b(); }", "function isolated() {}",
  ].join("\n") }), []);
});

test("cycles / groups overlapping loops and keeps import cycles and call recursion distinct", () => {
  using dir = createTempDirectory("phase-iii-cycles");
  const fn = (name: string) => "function:ring.ts#" + name;
  assert.deepEqual(cycles(dir.path, {
    "ring.ts": [
      "function a() { b(); }", "function b() { a(); c(); }", "function c() { b(); }",
      "function rec() { rec(); }", "function upstream() { a(); rec(); }",
    ].join("\n"),
    "east.ts": 'import "./west"; export {};',
    "west.ts": 'import "./east"; export {};',
    "outside.ts": 'import "./east"; export {};',
  }), [
    { members: ["file:east.ts", "file:west.ts"], kinds: ["IMPORTS"] },
    { members: [fn("a"), fn("b"), fn("c")], kinds: ["CALLS"] },
    { members: [fn("rec")], kinds: ["CALLS"] },
  ]);
});

test("cycles / breaking the return edge dissolves the component", () => {
  using dir = createTempDirectory("phase-iii-break-cycle");
  const files = { "a.ts": 'import "./b"; export {};', "b.ts": 'import "./a"; export {};' };
  assert.deepEqual(cycles(dir.path, files), [{ members: ["file:a.ts", "file:b.ts"], kinds: ["IMPORTS"] }]);
  assert.deepEqual(cycles(dir.path, { ...files, "b.ts": "export {};" }), []);
});

test("cycles / reports all relationship kinds internal to a mixed component", () => {
  using dir = createTempDirectory("phase-iii-cycle-kinds");
  assert.deepEqual(cycles(dir.path, { "mixed.ts": [
    "function a() { return b; }",
    "function b() { a(); }",
    "function outside() { a(); }",
  ].join("\n") }), [{ members: ["function:mixed.ts#a", "function:mixed.ts#b"], kinds: ["CALLS", "REFERENCES"] }]);
});
