import assert from "node:assert/strict";
import { statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { snapshotFixture } from "../../fixtures/snapshot-fixture.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

const sessionModule = new URL("../../../dist/experiments/typescript-experiments.js", import.meta.url);
const { createTypeScriptExperimentSession }: typeof import("../../../src/experiments/typescript-experiments.ts") =
  await import(sessionModule.href);

const compilerOptions = { strict: true, module: "esnext", moduleResolution: "bundler", types: [] };
const config = JSON.stringify({ compilerOptions, include: ["src/**/*.ts"] });

test("sibling overlays edit, add, and remove sources independently of each other and of disk", () => {
  using fixture = createTempDirectory("overlay");
  const servicePath = "src/user.ts";
  const service = "export function getUser(): string { return 'Ada'; }";
  const app = "import { getUser } from './user';\nexport function shout() { return getUser().toUpperCase(); }";
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, [servicePath]: service, "src/app.ts": app });
  const disk = snapshotFixture(fixture.path);

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const original = structuredClone(baseline);
  assert.deepEqual(baseline.rootFiles, ["src/app.ts", servicePath]);
  assert.equal(baseline.diagnostics, undefined);
  assert.deepEqual(baseline.edges.filter(({ kind }) => kind === "CALLS"), [{
    from: "function:src/app.ts#shout", kind: "CALLS", to: "function:src/user.ts#getUser",
    evidence: [{ file: "src/app.ts", line: 2, column: 34 }],
  }]);

  const widen = { files: new Map([[servicePath, service.replace("string", "string | null")]]) };
  const broken = analyzeExperiment(widen);
  const firstResult = structuredClone(broken);
  assert.deepEqual(broken.rootFiles, baseline.rootFiles);
  assert.partialDeepStrictEqual(broken.diagnostics, [{
    code: "TS2531", severity: "error", file: "src/app.ts", line: 2, column: 34,
  }]);
  assert.equal(broken.diagnostics?.length, 1);
  assert.deepEqual(snapshotFixture(fixture.path), disk);

  const relocated = "src/data/user.ts";
  const moved = analyzeExperiment({
    removedPaths: new Set([join(fixture.path, servicePath)]),
    files: new Map([[join(fixture.path, relocated), service], ["src/app.ts", app.replace("./user", "./data/user")]]),
  });
  assert.deepEqual(moved.rootFiles, ["src/app.ts", relocated]);
  assert.deepEqual(moved.sourceFiles, moved.rootFiles);
  assert.equal(moved.diagnostics, undefined);
  assert.deepEqual(moved.edges.filter(({ kind }) => kind === "CALLS"), [{
    from: "function:src/app.ts#shout", kind: "CALLS", to: "function:src/data/user.ts#getUser",
    evidence: [{ file: "src/app.ts", line: 2, column: 34 }],
  }]);
  assert.ok(moved.nodes.every(({ id }) => id !== "function:src/user.ts#getUser"));

  assert.deepEqual(analyzeExperiment(widen), firstResult);
  assert.deepEqual(broken, firstResult);
  assert.deepEqual(analyzeExperiment({}), original);
  assert.deepEqual(baseline, original);
  assert.deepEqual(snapshotFixture(fixture.path), disk);
});

test("a virtual directory target resolves a dangling link and contributes roots only within that experiment", () => {
  using fixture = createTempDirectory("overlay-link");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, include: ["src/**/*.ts"] }),
    "src/app.ts": "import { read } from './generated/reader';\nexport function consume() { return read(); }",
  });
  const target = join(fixture.path, "generated");
  symlinkSync(target, join(fixture.path, "src/generated"), "junction");
  const disk = snapshotFixture(fixture.path);

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  assert.deepEqual(baseline.rootFiles, ["src/app.ts"]);
  assert.deepEqual(baseline.diagnostics?.map(({ code, file, line }) => ({ code, file, line })), [
    { code: "TS2307", file: "src/app.ts", line: 1 },
  ]);
  const linked = analyzeExperiment({ files: new Map([[join(target, "reader.ts"), "export function read() { return 1; }"]]) });
  assert.deepEqual(linked.rootFiles, ["src/app.ts", "src/generated/reader.ts"]);
  assert.deepEqual(linked.sourceFiles, linked.rootFiles);
  assert.equal(linked.diagnostics, undefined);
  assert.deepEqual(linked.edges.filter(({ kind }) => kind === "CALLS").map(({ from, to }) => ({ from, to })), [
    { from: "function:src/app.ts#consume", to: "function:src/generated/reader.ts#read" },
  ]);
  assert.deepEqual(analyzeExperiment({}), baseline);
  assert.deepEqual(snapshotFixture(fixture.path), disk);
});

test("removing the only file matched by the glob returns an empty virtual graph", () => {
  using fixture = createTempDirectory("overlay-empty");
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, "src/entry.ts": "export const entry = 1;" });
  const disk = snapshotFixture(fixture.path);
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const empty = analyzeExperiment({ removedPaths: new Set(["src/entry.ts"]) });

  assert.deepEqual(baseline.rootFiles, ["src/entry.ts"]);
  assert.deepEqual(empty.rootFiles, []);
  assert.deepEqual(empty.sourceFiles, []);
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.edges, []);
  assert.deepEqual(empty.diagnostics?.map(({ code }) => code), ["TS18003"]);
  assert.deepEqual(analyzeExperiment({}), baseline);
  assert.deepEqual(snapshotFixture(fixture.path), disk);
});

test("MDX-only baselines and overlays retain the document without a no-input error", () => {
  using fixture = createTempDirectory("overlay-mdx-only");
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, "guide.mdx": "# Guide\n" });
  const configPath = join(fixture.path, "tsconfig.json");
  const mdxOnly = createTypeScriptExperimentSession(configPath);
  assert.deepEqual(mdxOnly.baseline.nodes.map(({ id }) => id), ["file:guide.mdx"]);
  assert.equal(mdxOnly.baseline.diagnostics, undefined);
  assert.deepEqual(mdxOnly.analyzeExperiment({}), mdxOnly.baseline);

  writeFixtureFiles(fixture.path, { "src/entry.ts": "export {};" });
  const disk = snapshotFixture(fixture.path);
  const mixed = createTypeScriptExperimentSession(configPath);
  assert.deepEqual(mixed.baseline.rootFiles, ["src/entry.ts"]);
  assert.deepEqual(mixed.analyzeExperiment({ removedPaths: new Set(["src/entry.ts"]) }), mdxOnly.baseline);
  assert.deepEqual(snapshotFixture(fixture.path), disk);
});

test("replacing a directory preserves virtual MDX the same way as physical MDX", () => {
  using fixture = createTempDirectory("overlay-mdx");
  using physical = createTempDirectory("overlay-mdx-physical");
  const replacement = {
    "src/new.ts": "export function read() { return 1; }",
    "src/guide.mdx": "import { read } from './new'\n\n{read()}",
  };
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config, "src/old.ts": "export const old = 1;", "src/guide.mdx": "# Old guide",
  });
  writeFixtureFiles(physical.path, { "tsconfig.json": config, ...replacement });
  const disk = snapshotFixture(fixture.path);

  const session = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const result = session.analyzeExperiment({
    removedPaths: new Set(["src"]),
    files: new Map(Object.entries(replacement)),
  });
  const expected = createTypeScriptExperimentSession(join(physical.path, "tsconfig.json")).baseline;
  assert.deepEqual(result, { ...expected, configPath: result.configPath });
  assert.deepEqual(result.edges.map(({ from, kind, to }) => [from, kind, to]), [
    ["file:src/guide.mdx", "CALLS", "function:src/new.ts#read"],
    ["file:src/guide.mdx", "IMPORTS", "file:src/new.ts"],
  ]);
  assert.deepEqual(session.analyzeExperiment({}), session.baseline);
  assert.deepEqual(snapshotFixture(fixture.path), disk);
});

test("a disk change to an inherited config invalidates the session even with restored mtime", () => {
  using fixture = createTempDirectory("overlay-baseline");
  const strict = JSON.stringify({ compilerOptions }) + "\n";
  writeFixtureFiles(fixture.path, {
    "base.json": strict,
    "tsconfig.json": '{"extends":"./base.json","include":["src/**/*.ts"]}',
    "src/app.ts": "export function read(value: { id: string } | null) { return value.id; }",
  });
  const base = join(fixture.path, "base.json");
  const { atime, mtime } = statSync(base);
  const project = join(fixture.path, "tsconfig.json");
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(project);
  assert.deepEqual(baseline.configFiles, ["base.json", "tsconfig.json"]);
  assert.deepEqual(baseline.diagnostics?.map(({ code }) => code), ["TS18047"]);

  writeFileSync(base, strict.replace('"strict":true', '"strict":false').trimEnd());
  utimesSync(base, atime, mtime);
  assert.throws(() => analyzeExperiment({ files: new Map([["base.json", strict]]) }), /baseline changed on disk.*base\.json/u);
  assert.equal(createTypeScriptExperimentSession(project).baseline.diagnostics, undefined);
  writeFileSync(base, strict);
  utimesSync(base, atime, mtime);
  assert.throws(() => analyzeExperiment({}), /baseline changed on disk.*base\.json/u);
  assert.deepEqual(createTypeScriptExperimentSession(project).baseline, baseline);
});
