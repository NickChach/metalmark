import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import type { ImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("impact reports reads of enum members through an imported alias", () => {
  using fixture = createTempDirectory("cli-enum");
  writeTypeScriptProject(fixture.path, '{"files":["app.ts"]}', {
    "state.ts": "export enum Status { Ready, End }",
    "app.ts": [
      'import { Status as Stage } from "./state";',
      'export function active(): boolean { return Stage.Ready === Stage["End"]; }',
    ].join("\n"),
  });
  const target = "enum-member:state.ts#Status.Ready";
  const report = runProjectCommand<ImpactReport>(fixture.path, "impact", ["--symbol", target, "--edge-kind", "READS"]);
  expect(report.dependents).toEqual([{
    id: "enum-member:state.ts#Status.End", targetId: target, distance: 1,
    path: [{
      from: "enum-member:state.ts#Status.End", to: target, kind: "READS",
      evidence: [{ file: "state.ts", line: 1, column: 29 }],
    }],
  }, {
    id: "function:app.ts#active", targetId: target, distance: 1,
    path: [{
      from: "function:app.ts#active", to: target, kind: "READS",
      evidence: [{ file: "app.ts", line: 2, column: 50 }],
    }],
  }]);
});
