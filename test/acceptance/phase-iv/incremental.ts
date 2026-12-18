import assert from "node:assert/strict";
import { readdirSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory, project, report, writeFixtureFiles } from "./project.ts";

interface CacheStats {
  reusedFiles: string[];
  rebuiltFiles: string[];
}

// Compare every public graph field, including diagnostics, inferred types and source evidence.
function refresh(dir: string, cache: string) {
  const { incremental, ...graph } = report<GraphReport & { incremental: CacheStats }>(dir, "-graph", "-cache-dir", cache);
  assert.ok(incremental, "missing incremental work report");
  const cold = report<GraphReport>(dir, "-graph");
  assert.deepEqual(graph, cold);
  assert.deepEqual([...incremental.reusedFiles, ...incremental.rebuiltFiles].sort(), cold.sourceFiles);
  return { graph, ...incremental };
}

const left = "export function left() { return 1; }";
const right = "export function next() { return 2; }";
const caller = 'import { left, next } from "./lib"; export function read() { return left(); }';
const files = { "lib.ts": left + "\n" + right, "caller.ts": caller, "stable.ts": "export const sentinel = 7;" };
const library = { "lib.ts": files["lib.ts"] };

test("incremental / persists a warm graph and reuses untouched files across processes", () => {
  using dir = createTempDirectory("warm");
  using cache = createTempDirectory("cache");
  project(dir.path, files);
  const first = refresh(dir.path, cache.path);
  assert.deepEqual(first.reusedFiles, []);
  assert.ok(readdirSync(cache.path).length > 0);
  const second = refresh(dir.path, cache.path);
  assert.deepEqual(second.rebuiltFiles, []);
  assert.deepEqual(second.graph, first.graph);
});

test("incremental / same size and timestamp edits replace stale edges without rebuilding unrelated files", () => {
  using dir = createTempDirectory("edit");
  using cache = createTempDirectory("cache");
  project(dir.path, files);
  const path = join(dir.path, "caller.ts");
  const stamp = new Date("2025-01-01T00:00:00Z");
  utimesSync(path, stamp, stamp);
  const before = statSync(path);
  const original = refresh(dir.path, cache.path);
  assert.ok(original.graph.edges.some(e => e.kind === "CALLS" && e.to === "function:lib.ts#left"));
  writeFixtureFiles(dir.path, { "caller.ts": caller.replace("left()", "next()") });
  utimesSync(path, stamp, stamp);
  assert.equal(statSync(path).size, before.size);
  assert.equal(statSync(path).mtimeMs, before.mtimeMs);
  const updated = refresh(dir.path, cache.path);
  assert.ok(updated.rebuiltFiles.includes("caller.ts"));
  assert.ok(updated.reusedFiles.includes("stable.ts"));
  assert.deepEqual(updated.graph.edges.filter(e => e.kind === "CALLS").map(e => e.to), ["function:lib.ts#next"]);
});

test("incremental / exported type changes invalidate unchanged callers and recovery clears diagnostics", () => {
  using dir = createTempDirectory("signature");
  using cache = createTempDirectory("cache");
  project(dir.path, { ...files, "caller.ts": caller.replace("read()", "read(): number") });
  const clean = refresh(dir.path, cache.path);
  assert.deepEqual(clean.graph.diagnostics ?? [], []);
  writeFixtureFiles(dir.path, { "lib.ts": files["lib.ts"].replace("return 1", "return 'x'") });
  const changed = refresh(dir.path, cache.path);
  assert.ok(changed.rebuiltFiles.includes("caller.ts"));
  assert.ok(changed.graph.diagnostics?.some(d => d.file === "caller.ts" && d.code === "TS2322"));
  writeFixtureFiles(dir.path, library);
  assert.deepEqual(refresh(dir.path, cache.path).graph, clean.graph);
});

test("incremental / discovers new imports and drops deleted targets, edges and evidence", () => {
  using dir = createTempDirectory("roots");
  using cache = createTempDirectory("cache");
  project(dir.path, { "caller.ts": caller });
  const missing = refresh(dir.path, cache.path);
  assert.ok(missing.graph.diagnostics?.some(d => d.code === "TS2307"));
  writeFixtureFiles(dir.path, library);
  const resolved = refresh(dir.path, cache.path);
  assert.deepEqual(resolved.graph.diagnostics ?? [], []);
  assert.ok(resolved.graph.edges.some(e => e.to === "function:lib.ts#left"));
  unlinkSync(join(dir.path, "lib.ts"));
  const removed = refresh(dir.path, cache.path);
  assert.deepEqual(removed.graph, missing.graph);
});

test("incremental / re-resolves imports after inherited compiler path changes", () => {
  using dir = createTempDirectory("config");
  using cache = createTempDirectory("cache");
  const config = (module: string) => JSON.stringify({
    compilerOptions: { types: [], module: "esnext", moduleResolution: "bundler", paths: { lib: ["./" + module] } },
  });
  writeFixtureFiles(dir.path, {
    "tsconfig.json": '{"extends":"./base.json"}', "base.json": config("a"),
    "a.ts": left, "b.ts": left, "read.ts": 'import { left } from "lib"; export const result = left();',
  });
  for (const module of ["a", "b"]) {
    writeFixtureFiles(dir.path, { "base.json": config(module) });
    const result = refresh(dir.path, cache.path);
    assert.deepEqual(result.graph.edges.filter(e => e.kind === "CALLS").map(e => e.to), ["function:" + module + ".ts#left"]);
  }
});

test("incremental / notices external declaration changes and never reuses a different project by path alone", () => {
  using first = createTempDirectory("first");
  using second = createTempDirectory("second");
  using cache = createTempDirectory("cache");
  const dependency = "node_modules/external/index.d.ts";
  const valid = {
    "read.ts": 'import { value } from "external"; export const result: number = value;',
    [dependency]: "export declare const value: number;",
  };
  project(first.path, valid);
  project(second.path, valid);
  assert.deepEqual(refresh(first.path, cache.path).graph.diagnostics ?? [], []);
  writeFixtureFiles(first.path, { [dependency]: "export declare const value: string;" });
  assert.ok(refresh(first.path, cache.path).graph.diagnostics?.some(d => d.code === "TS2322"));
  assert.deepEqual(refresh(second.path, cache.path).graph.diagnostics ?? [], []);
});
