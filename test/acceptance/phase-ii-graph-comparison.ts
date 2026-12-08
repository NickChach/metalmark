import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { DependencyEdge } from "../../src/graph/dependency-graph.ts";
import { config, transforms, type ExperimentCase } from "../fixtures/phase-ii-transformations.ts";
import { runCli } from "../fixtures/run-cli.ts";
import { snapshotFixture } from "../fixtures/snapshot-fixture.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const compiler = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));

type EdgeIdentity = Pick<DependencyEdge, "from" | "kind" | "to">;

interface GraphDelta {
  addedNodeIds: string[];
  removedNodeIds: string[];
  addedEdges: EdgeIdentity[];
  removedEdges: EdgeIdentity[];
}

type GraphExperiment = Pick<ExperimentCase, "baseline" | "modified" | "args" | "configText"> & { expected?: GraphDelta };

function edgeKey({ from, kind, to }: EdgeIdentity) {
  return JSON.stringify([from, kind, to]);
}

function graphIdentities(cwd: string) {
  const result = runCli(cli, cwd, ["graph", "--project", "tsconfig.json"], 20_000);
  assert.equal(result.status, 0, result.stderr);
  const graph: { nodes: { id: string }[]; edges: EdgeIdentity[] } = JSON.parse(result.stdout);
  return { nodes: new Set(graph.nodes.map(node => node.id)), edges: new Set(graph.edges.map(edgeKey)) };
}

function difference(left: Set<string>, right: Set<string>) {
  return [...left].filter(key => !right.has(key)).sort();
}

function normalizedDelta(delta: GraphDelta) {
  assert.ok(Array.isArray(delta.addedNodeIds), "addedNodeIds should be an array");
  assert.ok(Array.isArray(delta.removedNodeIds), "removedNodeIds should be an array");
  return {
    addedNodeIds: [...delta.addedNodeIds].sort(),
    removedNodeIds: [...delta.removedNodeIds].sort(),
    addedEdges: delta.addedEdges.map(edgeKey).sort(),
    removedEdges: delta.removedEdges.map(edgeKey).sort(),
  };
}

function verifyGraphExperiment({ baseline, modified, args, expected, configText = config }: GraphExperiment) {
  using before = mkdtempDisposableSync(join(tmpdir(), "metalmark-graph-before-"));
  using after = mkdtempDisposableSync(join(tmpdir(), "metalmark-graph-after-"));
  const originalFiles = { "tsconfig.json": configText, ...baseline };
  writeFixtureFiles(before.path, originalFiles);
  writeFixtureFiles(after.path, { ...originalFiles, ...modified });

  const disk = snapshotFixture(before.path);
  const original = graphIdentities(before.path);
  const edited = graphIdentities(after.path);
  const reference = {
    addedNodeIds: difference(edited.nodes, original.nodes),
    removedNodeIds: difference(original.nodes, edited.nodes),
    addedEdges: difference(edited.edges, original.edges),
    removedEdges: difference(original.edges, edited.edges),
  };
  if (expected) {
    assert.deepEqual(reference, normalizedDelta(expected), "physical graphs should match the hand-authored expectation");
    for (const [snapshot, cwd] of [["baseline", before.path], ["manually edited", after.path]]) {
      const result = runCli(compiler, cwd, ["--noEmit", "--pretty", "false", "--project", "tsconfig.json"], 20_000);
      assert.equal(result.status, 0, `${snapshot} fixture should compile cleanly\n${result.stdout}${result.stderr}`);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
  }

  const result = runCli(cli, before.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const report: { introducedDiagnostics: unknown; resolvedDiagnostics: unknown; graphDelta?: GraphDelta } =
    JSON.parse(result.stdout);
  if (expected) {
    assert.deepEqual(report.introducedDiagnostics, []);
    assert.deepEqual(report.resolvedDiagnostics, []);
  }
  assert.deepEqual(snapshotFixture(before.path), disk);

  const { graphDelta } = report;
  assert.ok(graphDelta, "experiment report should include graphDelta");
  assert.deepEqual(normalizedDelta(graphDelta), reference, "virtual changes should match the two physical graphs");
}

test("removing an unused import removes only its IMPORTS edge", () => {
  verifyGraphExperiment({
    baseline: {
      "app.ts": 'import { helper } from "./helper";\nimport "./anchor";',
      "anchor.ts": 'import "./helper";',
      "helper.ts": "export function helper(): number { return 1; }",
    },
    modified: { "app.ts": '\nimport "./anchor";' },
    args: ["--remove-import", "app.ts:1:1"],
    expected: {
      addedNodeIds: [],
      removedNodeIds: [],
      addedEdges: [],
      removedEdges: [{ from: "file:app.ts", kind: "IMPORTS", to: "file:helper.ts" }],
    },
  });
});

test("deleting one caller removes its node and call edge while the shifted caller keeps its edge", () => {
  verifyGraphExperiment({
    baseline: {
      "app.ts": [
        "function helper(): number { return 1; }",
        "function removeMe(): number {",
        "  return helper();",
        "}",
        "export function keepMe(): number { return helper(); }",
      ].join("\n"),
    },
    modified: {
      "app.ts": "function helper(): number { return 1; }\n\nexport function keepMe(): number { return helper(); }",
    },
    args: ["--symbol", "function:app.ts#removeMe", "--delete-function"],
    expected: {
      addedNodeIds: [],
      removedNodeIds: ["function:app.ts#removeMe"],
      addedEdges: [],
      removedEdges: [{ from: "function:app.ts#removeMe", kind: "CALLS", to: "function:app.ts#helper" }],
    },
  });
});

test("a coordinated rename replaces the symbol ID and redirects call and test edges", () => {
  verifyGraphExperiment({
    baseline: {
      "node_modules/vitest/package.json": '{"name":"vitest","types":"./index.d.ts"}',
      "node_modules/vitest/index.d.ts": "export declare function it(name: string, run: () => void): void;",
      "user.test.ts": "import { it } from 'vitest';\nimport { getUser } from './user';\nit('lookup', () => getUser());",
      "user.ts": 'export function getUser(): string { return "Ada"; }',
      "app.ts": 'import { getUser } from "./user";\nexport function printUser(): string { return getUser(); }',
    },
    modified: {
      "user.test.ts": "import { it } from 'vitest';\nimport { findUser } from './user';\nit('lookup', () => findUser());",
      "user.ts": 'export function findUser(): string { return "Ada"; }',
      "app.ts": 'import { findUser } from "./user";\nexport function printUser(): string { return findUser(); }',
    },
    args: ["--symbol", "function:user.ts#getUser", "--rename", "findUser", "--mode", "coordinated"],
    expected: {
      addedNodeIds: ["function:user.ts#findUser"],
      removedNodeIds: ["function:user.ts#getUser"],
      addedEdges: [
        { from: "function:app.ts#printUser", kind: "CALLS", to: "function:user.ts#findUser" },
        { from: "file:user.test.ts", kind: "TESTS", to: "function:user.ts#findUser" },
      ],
      removedEdges: [
        { from: "function:app.ts#printUser", kind: "CALLS", to: "function:user.ts#getUser" },
        { from: "file:user.test.ts", kind: "TESTS", to: "function:user.ts#getUser" },
      ],
    },
  });
});

test("removing the sole import of a non-root file drops the unreachable symbols and file nodes", () => {
  verifyGraphExperiment({
    configText: '{"compilerOptions":{"strict":true},"files":["app.ts"]}',
    baseline: {
      "app.ts": 'export const value = 1;\nimport "./helper";',
      "helper.ts": "export function helper() { return 1; }",
    },
    modified: { "app.ts": "export const value = 1;\n" },
    args: ["--remove-import", "app.ts:2:1"],
    expected: {
      addedNodeIds: [],
      removedNodeIds: ["file:app.ts", "file:helper.ts", "function:helper.ts#helper"],
      addedEdges: [],
      removedEdges: [{ from: "file:app.ts", kind: "IMPORTS", to: "file:helper.ts" }],
    },
  });
});

test("a return annotation can replace a type edge while preserving all node IDs", () => {
  const models = "export interface Current { id: string }\nexport interface Proposed { id: string }";
  verifyGraphExperiment({
    baseline: { "user.ts": `${models}\nexport function getUser(): Current { return { id: '42' }; }` },
    modified: { "user.ts": `${models}\nexport function getUser(): Proposed { return { id: '42' }; }` },
    args: ["--symbol", "function:user.ts#getUser", "--return-type", "Proposed"],
    expected: {
      addedNodeIds: [],
      removedNodeIds: [],
      addedEdges: [{ from: "function:user.ts#getUser", kind: "TYPE_DEPENDS_ON", to: "interface:user.ts#Proposed" }],
      removedEdges: [{ from: "function:user.ts#getUser", kind: "TYPE_DEPENDS_ON", to: "interface:user.ts#Current" }],
    },
  });
});

for (const fixture of transforms) {
  test(`graph comparison for ${fixture.name}`, () => verifyGraphExperiment(fixture));
}
