import { symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { compareChanges, queryGraph, queryImpact, queryTests } from "../../src/application.ts";
import { UnknownSymbolIdError } from "../../src/graph.ts";
import { projectRequest } from "../../src/project.ts";
import { config as mapperConfig, project as mapperProject } from "../acceptance/content-mappers/project.ts";
import { commitBaseline } from "../acceptance/phase-iii/project.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";
import { singleFileProject } from "../fixtures/single-file-project.ts";

const target = "function:app.ts#price";
const caller = "function:app.ts#total";
const source = [
  "export function price() { return 1; }",
  "export function total() { return price(); }",
  "export function checkout() { return total(); }",
];

test("impact supports combined and per-target traversal with typed options", () => {
  using fixture = singleFileProject("app.ts", source);
  const project = projectRequest(fixture.configPath);
  const combined = queryImpact(project, { targetIds: [target] });
  expect(combined).toMatchObject({
    targetIds: [target],
    dependents: [{ id: caller, distance: 1 }, { id: "function:app.ts#checkout", distance: 2 }],
  });
  expect(combined).not.toHaveProperty("diagnostics");
  expect(queryImpact(project, {
    targetIds: [target], perTarget: true, maxDepth: 1, includePaths: false, edgeKinds: new Set(["CALLS"]),
  })).toEqual({
    configPath: fixture.configPath, edgeKinds: ["CALLS"], targetIds: [target],
    byTarget: [{ targetId: target, dependents: [{ id: caller, distance: 1, targetId: target }] }],
  });
}, 15_000);

test("a missing target in a clean project raises the graph error", () => {
  using fixture = singleFileProject("app.ts", source);
  expect(() => queryImpact(projectRequest(fixture.configPath), { targetIds: [target, "missing"] }))
    .toThrow(UnknownSymbolIdError);
});

test("graph diagnostics survive both successful and missing-target impact queries", () => {
  using fixture = singleFileProject("app.ts", [...source, "const broken = ;"]);
  const project = projectRequest(fixture.configPath);
  const graph = queryGraph(project, true);
  expect(graph.diagnostics).toContainEqual(expect.objectContaining({ code: "TS1109", file: "app.ts" }));
  expect(graph.unresolved).toEqual([]);
  expect(graph).not.toHaveProperty("incoming");
  expect(queryImpact(project, { targetIds: [target] })).toMatchObject({
    diagnostics: graph.diagnostics, targetIds: [target],
  });
  expect(queryImpact(project, { targetIds: ["missing"] })).toMatchObject({
    configPath: fixture.configPath, diagnostics: graph.diagnostics,
    error: { code: "UNKNOWN_SYMBOL_ID", symbolId: "missing" },
  });
}, 15_000);

test("comparison reports changes from the requested Git snapshots", () => {
  using fixture = singleFileProject("app.ts", source);
  const directory = dirname(fixture.configPath);
  commitBaseline(directory);
  writeFileSync(join(directory, "app.ts"), source.join("\n").replace("return 1", "return 2"));
  const comparison = { base: "HEAD", head: "WORKTREE" };
  const report = compareChanges(projectRequest(fixture.configPath), comparison);
  expect(report).toMatchObject({
    configPath: fixture.configPath, comparison, diagnostics: { baseline: [], head: [] },
    changes: [{ id: target, status: "modified" }],
  });
}, 15_000);

test("comparison reports retain only the snapshot selectors used for that query", () => {
  using fixture = singleFileProject("app.ts", source);
  commitBaseline(dirname(fixture.configPath));
  const comparison = { base: "HEAD", head: "WORKTREE", requestId: "caller-only" };
  const report = compareChanges(projectRequest(fixture.configPath), comparison);
  comparison.head = "INDEX";
  expect(report.comparison).toStrictEqual({ base: "HEAD", head: "WORKTREE" });
}, 15_000);

test("test selection retains only the original Git selectors when the caller reuses its request", () => {
  using fixture = singleFileProject("app.ts", source);
  commitBaseline(dirname(fixture.configPath));
  writeFileSync(join(dirname(fixture.configPath), "app.ts"), source.join("\n").replace("return 1", "return 2"));
  const comparison = { base: "HEAD", head: "WORKTREE", requestId: "caller-only" };
  const report = queryTests(projectRequest(fixture.configPath), comparison);
  comparison.head = "INDEX";
  expect(report).toMatchObject({ targetIds: [target] });
  if (!("comparison" in report)) throw new Error("Missing Git comparison");
  expect(report.comparison).toStrictEqual({ base: "HEAD", head: "WORKTREE" });
}, 15_000);

test("Git diff and test selection resolve a retargeted project directory in each snapshot", () => {
  using fixture = createTempDirectory("comparison-link");
  const link = join(fixture.path, "active");
  for (const [directory, value] of [["old", 1], ["new", 2]] as const) {
    writeFixtureFiles(fixture.path, {
      [directory + "/base.json"]: '{"compilerOptions":{"types":[],"module":"esnext","moduleResolution":"bundler"}}',
      [directory + "/app/tsconfig.json"]: '{"extends":"../base.json","include":["*.ts"]}',
      [directory + "/app/main.ts"]: 'import { price } from "../shared"; export function total() { return price(); }',
      [directory + "/shared.ts"]: `export function price() { return ${value}; }\n`,
    });
  }
  symlinkSync("old/app", link, "dir");
  commitBaseline(fixture.path);
  unlinkSync(link);
  symlinkSync("new/app", link, "dir");

  const project = projectRequest(join(link, "tsconfig.json"));
  const comparison = { base: "HEAD", head: "WORKTREE" };
  const id = "function:../shared.ts#price";
  const report = compareChanges(project, comparison);
  expect(report.changes).toMatchObject([{ id, status: "modified" }]);
  expect(report.files).toMatchObject([{ path: "../shared.ts", diff: [
    { kind: "deletion", text: "export function price() { return 1; }" },
    { kind: "addition", text: "export function price() { return 2; }" },
  ] }]);
  expect(queryTests(project, comparison)).toMatchObject({ targetIds: [id] });
}, 30_000);

test("linked Git projects check inherited mapper registrations against the live link", () => {
  using fixture = mapperProject();
  const link = join(fixture.dir, "active");
  writeFixtureFiles(fixture.dir, {
    "real/base.json": JSON.stringify(mapperConfig),
    "real/app/tsconfig.json": '{"extends":"../base.json","include":["*.ts"]}',
    "real/app/main.ts": "export const value = 1;",
    "other/tsconfig.json": '{"compilerOptions":{"types":[]}}',
  });
  symlinkSync("real/app", link, "dir");
  commitBaseline(fixture.dir);
  const project = { configFile: join(link, "tsconfig.json"), runExternalCode: true };
  const comparison = { base: "HEAD", head: "INDEX" };
  expect(compareChanges(project, comparison).changes).toEqual([]);

  unlinkSync(link);
  symlinkSync("other", link, "dir");
  expect(() => compareChanges(project, comparison)).toThrow(/registrations that differ from the local project/);
}, 20_000);
