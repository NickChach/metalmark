import assert from "node:assert/strict";
import { symlinkSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import { snapshotFixture } from "../../fixtures/snapshot-fixture.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { config, invoke, optIn, panel, project as mapperProject, report } from "../content-mappers/project.ts";
import { command, commitBaseline, git } from "./project.ts";

type Files = Record<string, string>;
const settings = JSON.stringify({ compilerOptions: { types: [], module: "esnext", strict: true } });
const flag = "-include-unresolved";

function compare(dir: string, files: Files, selection: string[], project = "tsconfig.json") {
  using physical = createTempDirectory("physical-graph");
  writeFixtureFiles(physical.path, files);
  const args = ["-graph", "-project", project];
  const expected = report<GraphReport>(physical.path, ...args, flag);
  const before = snapshotFixture(dir);
  const { snapshot, ...graph } = report<GraphReport & { snapshot: Record<string, string> }>(dir, ...args, ...selection, flag);
  const { unresolved, callImplementations, ...ordinary } = graph;
  assert.ok(Array.isArray(callImplementations));
  assert.ok(Array.isArray(unresolved));
  assert.deepEqual(report(dir, ...args, ...selection), { snapshot, ...ordinary });
  assert.deepEqual(snapshotFixture(dir), before);
  assert.equal(snapshot.repository, basename(dir));
  if (selection[0] === "-revision") {
    assert.equal(snapshot.revision, selection[1]);
    if (!["INDEX", "WORKTREE"].includes(selection[1])) {
      assert.equal(snapshot.tree, git(dir, "rev-parse", selection[1] + "^{tree}").trim());
    }
  } else {
    assert.equal(snapshot.base, selection[1]);
    assert.equal(snapshot.patch, selection[3]);
    assert.equal(snapshot.baseTree, git(dir, "rev-parse", selection[1] + "^{tree}").trim());
  }
  assert.deepEqual(graph, { ...expected, configPath: join(dir, project) });
  return graph;
}

const base = {
  "tsconfig.json": settings, "model.ts": "export interface Card {}",
  "app.ts": "import type { Card } from './model';",
};
const runtime = { ...base, "app.ts": "import { Card } from './model';" };
const sideEffect = { ...base, "app.ts": "import './model';" };

function classification(graph: GraphReport) {
  return graph.edges.find(edge => edge.kind === "IMPORTS")?.evidence[0].import?.kind;
}

test("snapshot / branch, hash, parent and HEAD preserve import-only edits", () => {
  using repo = createTempDirectory("graph-history");
  const dir = repo.path;
  writeFixtureFiles(dir, base);
  commitBaseline(dir);
  const hash = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "branch", "original");
  writeFixtureFiles(dir, runtime);
  git(dir, "commit", "-qam", "runtime");
  writeFixtureFiles(dir, { "app.ts": "export const dirty = true;" });
  for (const rev of ["original", hash, "HEAD~1"]) {
    assert.equal(classification(compare(dir, base, ["-revision", rev])), "type-only");
  }
  assert.equal(classification(compare(dir, runtime, ["-revision", "HEAD"])), "runtime");
  assert.deepEqual(command(dir, "diff", ["--base", hash, "--head", "HEAD"]).changes, []);
});

test("snapshot / staged side effects and unstaged moves, deletions and untracked files", () => {
  using repo = createTempDirectory("graph-index");
  const dir = repo.path;
  writeFixtureFiles(dir, base);
  commitBaseline(dir);
  writeFixtureFiles(dir, sideEffect);
  git(dir, "add", "app.ts");
  unlinkSync(join(dir, "model.ts"));
  const work = {
    "tsconfig.json": settings, "new/model.ts": base["model.ts"], "empty.ts": "// no declarations",
    "app.ts": "import './new/model';\nimport './missing';\nimport(name);",
  };
  writeFixtureFiles(dir, work);
  assert.equal(classification(compare(dir, sideEffect, ["-revision", "INDEX"])), "side-effect");
  const graph = compare(dir, work, ["-revision", "WORKTREE"]);
  assert.ok(graph.sourceFiles.includes("empty.ts"));
  assert.deepEqual(graph.unresolved?.map(site => site.reason), ["relative-path", "computed-specifier"]);
});

test("snapshot / patch adds and removes imports against a non-current baseline", () => {
  using repo = createTempDirectory("graph-patch");
  const dir = repo.path;
  writeFixtureFiles(dir, base);
  commitBaseline(dir);
  writeFixtureFiles(dir, sideEffect);
  const patch = git(dir, "diff");
  writeFixtureFiles(dir, { "proposal.patch": patch });
  const before = snapshotFixture(dir);
  const explicit = compare(dir, sideEffect, ["-base", "HEAD", "-patch", "proposal.patch"]);
  const implicit = report<GraphReport & { snapshot: unknown }>(dir, "-graph", "-patch", "proposal.patch", flag);
  assert.deepEqual(implicit, {
    ...explicit, snapshot: { repository: basename(dir), base: "HEAD",
      baseTree: git(dir, "rev-parse", "HEAD^{tree}").trim(), patch: "proposal.patch" },
  });
  assert.deepEqual(snapshotFixture(dir), before);
  writeFixtureFiles(dir, { "app.ts": "// removed" });
  git(dir, "commit", "-qam", "removed");
  writeFixtureFiles(dir, { "proposal.patch": patch, "app.ts": "export const dirty = 1;" });
  git(dir, "add", "app.ts");
  writeFixtureFiles(dir, { "app.ts": "export const dirty = 2;" });
  assert.equal(classification(compare(dir, sideEffect, ["-base", "HEAD~1", "-patch", "proposal.patch"])), "side-effect");
  assert.equal(classification(compare(dir, { ...base, "app.ts": "// removed" }, ["-revision", "HEAD"])), undefined);
});

test("snapshot / inherited paths and re-exports redirect an unchanged consumer", () => {
  using repo = createTempDirectory("graph-alias");
  const dir = repo.path;
  const paths = (name: string) => JSON.stringify({
    compilerOptions: { module: "esnext", types: [], paths: { target: ["./" + name] } },
  });
  const files = {
    "tsconfig.json": '{"files":[],"references":[{"path":"./pkg"}]}',
    "pkg/tsconfig.json": '{"extends":"../base.json"}', "base.json": paths("pkg/a"),
    "pkg/a.ts": "export function go() { return 1; }", "pkg/b.ts": "export function go() { return 'b'; }",
    "pkg/barrel.ts": "export { go } from 'target';",
    "pkg/use.ts": "import { go } from './barrel'; export const x: number = go();",
  };
  writeFixtureFiles(dir, files);
  commitBaseline(dir);
  const staged = { ...files, "base.json": paths("pkg/b") };
  writeFixtureFiles(dir, staged);
  git(dir, "add", "base.json");
  const live = { ...staged, "pkg/barrel.ts": "export { go } from './a';" };
  writeFixtureFiles(dir, live);
  for (const [rev, expected, target] of [["HEAD", files, "a"], ["INDEX", staged, "b"], ["WORKTREE", live, "a"]] as const) {
    const graph = compare(dir, expected, ["-revision", rev], "pkg/tsconfig.json");
    assert.ok(graph.edges.some(edge => edge.kind === "CALLS" && edge.to === "function:" + target + ".ts#go"));
    assert.equal(!!graph.diagnostics?.some(item => item.code === "TS2322"), target === "b");
  }
  unlinkSync(join(dir, "pkg/tsconfig.json"));
  assert.ok(compare(dir, files, ["-revision", "HEAD"]).diagnostics?.some(item => item.code === "SOLUTION_CONFIG"));
  compare(dir, files, ["-revision", "HEAD"], "pkg/tsconfig.json");
});

test("snapshot / a cycle and a compiler error appear and disappear", () => {
  using repo = createTempDirectory("graph-cycle");
  const dir = repo.path;
  const clean = { "tsconfig.json": settings, "a.ts": "import './b';", "b.ts": "export {}; Math.random();" };
  writeFixtureFiles(dir, clean);
  commitBaseline(dir);
  const broken = { ...clean, "b.ts": "import './a'; import 'absent'; function run(cb: () => void) { cb(); }" };
  writeFixtureFiles(dir, broken);
  git(dir, "add", "b.ts");
  writeFixtureFiles(dir, clean);
  for (const [rev, files] of [["HEAD", clean], ["INDEX", broken], ["WORKTREE", clean]] as const) {
    const graph = compare(dir, files, ["-revision", rev]);
    const cycle = rev === "INDEX";
    const imports = graph.edges.filter(edge => edge.kind === "IMPORTS").map(edge => [edge.from, edge.to]);
    assert.deepEqual(imports, cycle
      ? [["file:a.ts", "file:b.ts"], ["file:b.ts", "file:a.ts"]]
      : [["file:a.ts", "file:b.ts"]]);
    assert.equal(!!graph.diagnostics?.some(item => item.code === "TS2882"), cycle);
    assert.equal(graph.unresolved?.length, cycle ? 2 : 1);
    assert.deepEqual(graph.unresolved?.flatMap(site => site.kind === "CALLS" ? [site.destination] : []),
      [cycle ? "dynamic" : "standard-library"]);
    assert.deepEqual(graph.unresolved?.flatMap(site => site.kind === "CALLS" && site.evidence?.signature
      ? [site.evidence.signature] : []), cycle
      ? [{ origin: "project-local", file: "b.ts", line: 1, column: 49, kind: "FunctionType" }] : []);
  }
});

test("snapshot / invalid selectors, absent projects and bad patches fail without JSON", () => {
  using repo = createTempDirectory("graph-errors");
  const dir = repo.path;
  writeFixtureFiles(dir, base);
  commitBaseline(dir);
  writeFixtureFiles(dir, runtime);
  const patch = git(dir, "diff");
  git(dir, "commit", "-qam", "changed");
  writeFixtureFiles(dir, { "bad.patch": "invalid", "stale.patch": patch });
  const before = snapshotFixture(dir);
  for (const args of [
    ["-revision"], ["-revision", "not-a-revision"], ["-revision", ""], ["-base", "HEAD"],
    ["-revision", "INDEX", "-patch", "bad.patch"], ["-revision", "HEAD", "-project", "missing.json"],
    ["-patch", "bad.patch"], ["-patch", "stale.patch"], ["-patch", "missing.patch"],
  ]) {
    const result = invoke(dir, "-graph", ...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.ok(result.stderr);
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(snapshotFixture(dir), before);
});

test("snapshot / mapper coverage and inherited execution permission follow the selected config", () => {
  using p = mapperProject({
    "tsconfig.json": '{"extends":"./base.json"}', "base.json": JSON.stringify(config),
    [panel]: "export function load(s: string) { return import(s); }",
  });
  commitBaseline(p.dir);
  const disabled = report<GraphReport>(p.dir, "-graph", "-revision", "HEAD", flag);
  assert.ok(disabled.diagnostics?.some(item => item.code === "TS18068"));
  assert.deepEqual(p.events(), []);
  const enabled = report<GraphReport & { snapshot?: unknown }>(p.dir, "-graph", "-revision", "HEAD", flag, optIn);
  delete enabled.snapshot;
  assert.deepEqual(enabled, report(p.dir, "-graph", flag, optIn));
  assert.ok(enabled.unresolved?.some(site => site.file === panel && site.line === 1 && site.column === 42));
  writeFixtureFiles(p.dir, { "base.json": JSON.stringify({ ...config, contentMappers: [{ package: "other-mapper" }] }) });
  const patch = git(p.dir, "diff");
  git(p.dir, "add", "base.json");
  writeFixtureFiles(p.dir, { "base.json": JSON.stringify(config), "mapper.patch": patch });
  const events = p.events();
  for (const args of [["-revision", "INDEX"], ["-patch", "mapper.patch"]]) {
    const result = invoke(p.dir, "-graph", ...args, optIn);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /mapper/i);
    assert.equal(result.stdout, "");
    assert.deepEqual(p.events(), events);
  }
});

test("snapshot / a live link to another repository cannot redirect historical analysis", () => {
  using repo = createTempDirectory("graph-owner");
  using other = createTempDirectory("graph-other");
  const dir = repo.path;
  writeFixtureFiles(dir, { "a/tsconfig.json": settings, "a/main.ts": "export const expected = 1;" });
  const link = join(dir, "active");
  symlinkSync("a", link, "dir");
  commitBaseline(dir);
  writeFixtureFiles(other.path, { "tsconfig.json": settings, "other.ts": "export const wrong = 1;" });
  commitBaseline(other.path);
  unlinkSync(link);
  symlinkSync(other.path, link, "dir");
  const expected = report(dir, "-graph", "-project", "a/tsconfig.json");
  const before = snapshotFixture(dir);
  for (const rev of ["HEAD", "INDEX"]) {
    const { snapshot, ...graph } = report<GraphReport & { snapshot: { repository: string } }>(
      dir, "-graph", "-project", "active/tsconfig.json", "-revision", rev,
    );
    assert.equal(snapshot.repository, basename(dir));
    assert.deepEqual(graph, expected);
    assert.deepEqual(snapshotFixture(dir), before);
  }
});

test("snapshot / a retargeted project symlink follows each tree, index and patch", () => {
  using repo = createTempDirectory("graph-link");
  const dir = repo.path;
  const files: Files = {};
  for (const name of ["a", "b", "c"]) {
    files[name + "/tsconfig.json"] = settings;
    files[name + "/main.ts"] = "export const " + name + " = 1;";
  }
  writeFixtureFiles(dir, files);
  const link = join(dir, "active");
  symlinkSync("a", link, "dir");
  commitBaseline(dir);
  unlinkSync(link);
  symlinkSync("b", link, "dir");
  git(dir, "add", "active");
  writeFixtureFiles(dir, { "move.patch": git(dir, "diff", "--cached") });
  unlinkSync(link);
  symlinkSync("c", link, "dir");
  const before = snapshotFixture(dir);
  for (const [name, args] of [
    ["a", ["-revision", "HEAD"]], ["b", ["-revision", "INDEX"]],
    ["c", ["-revision", "WORKTREE"]], ["b", ["-patch", "move.patch"]],
  ] as const) {
    const { snapshot, ...actual } = report<GraphReport & { snapshot: unknown }>(
      dir, "-graph", "-project", "active/tsconfig.json", flag, ...args,
    );
    assert.ok(snapshot);
    assert.deepEqual(actual, report(dir, "-graph", "-project", name + "/tsconfig.json", flag));
    assert.deepEqual(snapshotFixture(dir), before);
  }
});
