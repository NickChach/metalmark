import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { compareChanges, queryGraph, queryImpact } from "../../src/application.ts";
import { UnknownSymbolIdError } from "../../src/graph.ts";
import { projectRequest } from "../../src/project.ts";
import { commitBaseline } from "../acceptance/phase-iii/project.ts";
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
