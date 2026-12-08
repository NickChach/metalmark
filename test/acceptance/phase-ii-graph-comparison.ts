import assert from "node:assert/strict";
import { mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { DependencyEdge } from "../../src/graph/dependency-graph.ts";
import { config, transforms, type ExperimentCase } from "../fixtures/phase-ii-transformations.ts";
import { runCli } from "../fixtures/run-cli.ts";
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

  const entries = readdirSync(before.path, { recursive: true }).sort();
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
  assert.deepEqual(readdirSync(before.path, { recursive: true }).sort(), entries);
  for (const [file, contents] of Object.entries(originalFiles)) {
    assert.deepEqual(readFileSync(join(before.path, file)), Buffer.from(contents), `${file} on disk`);
  }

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

test("a coordinated rename replaces the symbol ID and redirects the cross-file call edge", () => {
  verifyGraphExperiment({
    baseline: {
      "user.ts": 'export function getUser(): string { return "Ada"; }',
      "app.ts": 'import { getUser } from "./user";\nexport function printUser(): string { return getUser(); }',
    },
    modified: {
      "user.ts": 'export function findUser(): string { return "Ada"; }',
      "app.ts": 'import { findUser } from "./user";\nexport function printUser(): string { return findUser(); }',
    },
    args: ["--symbol", "function:user.ts#getUser", "--rename", "findUser", "--mode", "coordinated"],
    expected: {
      addedNodeIds: ["function:user.ts#findUser"],
      removedNodeIds: ["function:user.ts#getUser"],
      addedEdges: [{ from: "function:app.ts#printUser", kind: "CALLS", to: "function:user.ts#findUser" }],
      removedEdges: [{ from: "function:app.ts#printUser", kind: "CALLS", to: "function:user.ts#getUser" }],
    },
  });
});

for (const fixture of transforms) {
  test(`graph comparison for ${fixture.name}`, () => verifyGraphExperiment(fixture));
}
