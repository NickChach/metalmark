import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../../fixtures/run-cli.ts";
import { createTempDirectory } from "../phase-iv/project.ts";
import { expected, prepare, scenarios, type Scenario } from "../reporting/fixtures.ts";
import { experiments, prepareExperiment } from "./experiments.ts";

function checkWorkflow(directory: string, args: string[], baseline: string, status = 0) {
  const result = runCli("--experimental-test-module-mocks", directory, [
    "--disable-warning=ExperimentalWarning", join(import.meta.dirname, "observe.ts"), ...args,
  ], 60_000);
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, baseline);
  const reports: string[] = JSON.parse(readFileSync(join(directory, "delegated.json"), "utf8"));
  assert.ok(reports.includes(result.stdout), "Expected a Reporting result returned through Application");
}

for (const name of Object.keys(scenarios) as Scenario[]) {
  test(name, () => {
    using directory = createTempDirectory("cli");
    prepare(directory.path, name);
    checkWorkflow(directory.path, scenarios[name], expected(directory.path, name), name === "impact-unknown" ? 1 : 0);
  });
}

for (const [name, args] of Object.entries(experiments)) {
  test(name, () => {
    using directory = createTempDirectory("cli");
    prepareExperiment(directory.path);
    const baseline = readFileSync(join(import.meta.dirname, "expected", name + ".json"), "utf8")
      .replaceAll("<project>", JSON.stringify(directory.path).slice(1, -1));
    checkWorkflow(directory.path, ["-experiment", ...args, "-project", "tsconfig.json"], baseline);
  });
}
