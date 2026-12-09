import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectDiagnostic } from "../../../src/project/typescript-project-diagnostics.ts";
import { snapshotFixture } from "../../fixtures/snapshot-fixture.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";
import { defaultConfig, runBuiltProjectCommand } from "./project.ts";

test("reports introduced and resolved MDX type errors when dependency edges survive", () => {
  using fixture = createTempDirectory("experiment-mdx-diagnostics");
  writeTypeScriptProject(fixture.path, defaultConfig, {
    "entry.ts": "export function read(value?: number) { return value; }",
    "content/guide.mdx": [
      "import { read } from '../entry'",
      "",
      "> {read()}",
      "",
      "{read('Ada')}",
      "",
      "```js",
      "read('ignored')",
      "```",
    ].join("\n"),
  });
  const disk = snapshotFixture(fixture.path);
  const result = runBuiltProjectCommand(fixture.path, "experiment", [
    "--symbol", "function:entry.ts#read", "--parameters", "value: string",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const report: {
    introducedDiagnostics: ProjectDiagnostic[];
    resolvedDiagnostics: ProjectDiagnostic[];
    graphDelta: { addedEdges: unknown[]; removedEdges: unknown[] };
    affectedMdxReferences?: unknown[];
  } = JSON.parse(result.stdout);
  assert.deepEqual(report.introducedDiagnostics, [{
    code: "TS2554", severity: "error", message: "Expected 1 arguments, but got 0.",
    file: "content/guide.mdx", line: 3, column: 4,
  }]);
  assert.deepEqual(report.resolvedDiagnostics, [{
    code: "TS2345", severity: "error", message: "Argument of type 'string' is not assignable to parameter of type 'number'.",
    file: "content/guide.mdx", line: 5, column: 7,
  }]);
  assert.deepEqual(report.graphDelta.addedEdges, []);
  assert.deepEqual(report.graphDelta.removedEdges, []);
  assert.equal(report.affectedMdxReferences, undefined);
  assert.deepEqual(snapshotFixture(fixture.path), disk);
});
