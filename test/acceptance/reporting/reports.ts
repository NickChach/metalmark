import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { runCli } from "../../fixtures/run-cli.ts";
import { createTempDirectory, git, invoke } from "../phase-iv/project.ts";
import { prepare, scenarios, type Scenario } from "./fixtures.ts";

function expected(directory: string, name: Scenario) {
  const fixture = readFileSync(join(import.meta.dirname, "expected", name + ".json"), "utf8");
  const report = fixture.replaceAll("<project>", JSON.stringify(directory).slice(1, -1))
    .replaceAll("<repository>", basename(directory));
  return name === "graph-revision" ? report.replace("<tree>", git(directory, "rev-parse", "HEAD^{tree}").trim()) : report;
}

const names = Object.keys(scenarios) as Scenario[];
for (const name of names) {
  test(name, () => {
    using directory = createTempDirectory("reporting");
    prepare(directory.path, name);
    const result = invoke(directory.path, scenarios[name], name === "impact-unknown" ? 1 : 0);
    assert.equal(result.stderr, "");
    // Compare the wire format, including optional keys, ordering, indentation and final newline.
    const baseline = expected(directory.path, name);
    JSON.parse(baseline);
    assert.equal(result.stdout, baseline);
  });
}

test("invalid arguments stay on stderr", () => {
  using directory = createTempDirectory("reporting");
  const result = invoke(directory.path, ["-impact"], 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "The impact command requires --symbol <id>.\n");
});

test("every JSON command is covered", () => {
  using directory = createTempDirectory("reporting");
  const help = runCli(join(import.meta.dirname, "../../../dist/cli.js"), directory.path, ["-help"], 10_000);
  assert.equal(help.status, 0, help.stderr);
  const commands = Array.from(help.stdout.matchAll(/^  metalmark (-[a-z-]+) /gmu), match => match[1]);
  // The visualiser starts a server instead of returning a JSON document.
  assert.deepEqual(commands.filter(command => command !== "-visualiser").sort(),
    [...new Set(names.map(name => scenarios[name][0]))].sort());
});

test("Reporting returns the public reports before CLI emission", () => {
  assert.ok(existsSync(new URL("../../../src/reporting.ts", import.meta.url)), "Missing src/reporting.ts");
  for (const name of names) {
    using directory = createTempDirectory("reporting");
    prepare(directory.path, name);
    const result = runCli("--experimental-test-module-mocks", directory.path, [
      "--disable-warning=ExperimentalWarning", join(import.meta.dirname, "observe.ts"), ...scenarios[name],
    ], 60_000);
    assert.equal(result.stderr, "", name + "\n" + result.stderr);
    assert.equal(result.status, name === "impact-unknown" ? 1 : 0, name);
    assert.equal(result.stdout, expected(directory.path, name), name);
    const reports: string[] = JSON.parse(readFileSync(join(directory.path, "observed.json"), "utf8"));
    assert.ok(reports.includes(result.stdout), name + " did not emit a report returned through src/reporting.ts");
  }
});
