import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { basename, join } from "node:path";
import { test } from "node:test";
import { runCli } from "../../fixtures/run-cli.ts";
import { createTempDirectory, git, writeFixtureFiles } from "../phase-iv/project.ts";
import { expected, prepare } from "../reporting/fixtures.ts";

function request(mode: "committed" | "unborn" | "sample") {
  using fixture = createTempDirectory("dashboard");
  const directory = fixture.path;
  if (mode !== "sample") {
    prepare(directory, mode === "committed" ? "diff" : "graph-expanded");
    if (mode === "unborn") git(directory, "init", "--quiet");
    writeFixtureFiles(directory, { "empty.ts": "// No declarations or imports.\n" });
  }
  const result = runCli("--experimental-test-module-mocks", directory, [
    "--disable-warning=ExperimentalWarning", "--import", join(import.meta.dirname, "observe.ts"),
    join(import.meta.dirname, "request.ts"), mode,
  ], 75_000);
  assert.equal(result.status, 0, result.stderr || result.signal || mode);
  function calls(resource: string): { report: unknown; converted: boolean }[] {
    const log = join(directory, resource + ".jsonl");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  }
  const read = (name: string) => JSON.parse(readFileSync(join(directory, name + ".json"), "utf8"));
  const observed = { project: calls("project"), comparison: calls("comparison") };
  return { directory, observed, project: read("project"), comparison: mode === "sample" ? undefined : read("comparison") };
}

test("sample mode returns the sample marker and no comparison", () => {
  const sample = request("sample");
  assert.deepEqual(sample.project, { sample: true });
  assert.deepEqual(sample.observed, { project: [], comparison: [] });
});

for (const mode of ["committed", "unborn"] as const) {
  // Share the two real HTTP responses between contract and delegation checks.
  let response: ReturnType<typeof request>;
  function responses() {
    return response ??= request(mode);
  }

  test(mode + " project preserves graph data and files without declarations", () => {
    const { directory, project } = responses();
    const { nodes, edges, unresolved, callImplementations } = JSON.parse(expected(directory, "graph-expanded"));
    assert.deepEqual(project, {
      name: basename(directory),
      nodes: [...nodes, ...["empty.ts", "node.d.ts"].map(file => ({ id: "file:" + file, kind: "file", name: file, file }))],
      edges, unresolvedCalls: unresolved, callImplementations, diagnostics: [],
    });
  });

  test(mode + " comparison preserves the dashboard response", () => {
    const { directory, comparison } = responses();
    if (mode === "unborn") {
      assert.deepEqual(comparison, { unavailable: "Git changes require a repository with at least one commit." });
    } else {
      const { configPath, ...report } = JSON.parse(expected(directory, "diff"));
      assert.deepEqual(comparison, report);
    }
  });

  for (const resource of ["project", "comparison"] as const) {
    test(mode + " worker obtains the finished " + resource + " response through Application", () => {
      const result = responses();
      const call = result.observed[resource].find(item => isDeepStrictEqual(item.report, result[resource]));
      assert.ok(call, "The worker must receive the complete " + resource + " response from Application");
      if (mode === "committed" || resource === "project") {
        assert.ok(call.converted, "Application must obtain the report from Reporting");
      }
    });
  }
}
