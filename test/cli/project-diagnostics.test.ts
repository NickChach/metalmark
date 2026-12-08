import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import type { ImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("impact includes syntax and unresolved import errors in a partial report", () => {
  using fixture = createTempDirectory("cli-diagnostics");
  writeTypeScriptProject(fixture.path, '{"files":["app.ts"]}', {
    "app.ts": [
      'import { missing } from "./missing";',
      "export function run() { return missing(); }",
      "export const broken = ;",
    ].join("\n"),
  });
  const target = "function:app.ts#run";
  const report = runProjectCommand<ImpactReport>(fixture.path, "impact", ["--symbol", target]);
  expect(report).toMatchObject({ targetIds: [target], dependents: [] });
  expect(report.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "TS1109", severity: "error", file: "app.ts", line: 3, column: 23 }),
    expect.objectContaining({ code: "TS2307", severity: "error", file: "app.ts", line: 1, column: 25 }),
  ]));
});

test("solution config reports why the graph is empty and why impact cannot resolve a target", () => {
  using fixture = createTempDirectory("cli-solution");
  writeTypeScriptProject(fixture.path, '{"files":[],"references":[{"path":"./app"}]}', {
    "app/tsconfig.json": '{"files":["app.ts"],"compilerOptions":{"composite":true}}',
    "app/app.ts": "export function run() {}",
  });
  const graph = runProjectCommand<{ diagnostics?: unknown[] }>(fixture.path, "graph");
  expect(graph).toMatchObject({
    nodes: [], edges: [],
    diagnostics: [{ code: "SOLUTION_CONFIG", severity: "warning", projectReferences: ["app"] }],
  });

  const symbolId = "function:app.ts#run";
  const report = runProjectCommand(fixture.path, "impact", ["--symbol", symbolId], 1);
  expect(report).toMatchObject({ diagnostics: graph.diagnostics, error: { code: "UNKNOWN_SYMBOL_ID", symbolId } });
});
