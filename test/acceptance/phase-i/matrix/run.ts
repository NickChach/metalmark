import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { runCli } from "../../../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../../../fixtures/write-fixture-files.ts";
import { checkDependencyDiagnostics, checkSignatureDiagnostics } from "./diagnostics.ts";
import { checkLiteralKeys, checkRetargetedCall } from "./edits.ts";
import { buildPhaseIFixture } from "./fixture.ts";
import type { MatrixProject } from "./project.ts";
import { checkRelationships } from "./relationships.ts";
import { readReports } from "./reports.ts";
import { checkLineShift, checkSymbols } from "./symbols.ts";

using directory = createTempDirectory("acceptance");
const configPath = join(directory.path, "tsconfig.json");
const cli = fileURLToPath(new URL("../../../../dist/cli.js", import.meta.url));
const fixture = buildPhaseIFixture({ assertedKeys: true });
writeFixtureFiles(directory.path, fixture.files);

function report<T>(command: string, ...args: string[]): T {
  const { status, signal, stdout, stderr } = runCli(cli, process.cwd(), [command, "--project", configPath, ...args], 30_000);
  if (stderr) process.stderr.write(stderr);
  assert.equal(status, 0, `${command} exited with ${signal ?? status}\n${stdout}`);
  return JSON.parse(stdout);
}

const cases = new Map<string, { name: string; passed: number; failures: string[] }>();
function check(name: string, ok: boolean, description: string) {
  let result = cases.get(name);
  if (!result) {
    result = { name, passed: 0, failures: [] };
    cases.set(name, result);
  }
  if (ok) result.passed++;
  else result.failures.push(description);
}
const clean = <T>(command: string, ...args: string[]) => {
  const data = report<T & { diagnostics?: unknown[] }>(command, ...args);
  assert.deepEqual(data.diagnostics ?? [], [], command + " fixture diagnostics");
  return data;
};

const project: MatrixProject = { path: directory.path, configPath, fixture, check, report, clean };
const { graph, symbols, nodeIds } = readReports(project);
checkSymbols(project, symbols, nodeIds);
checkRelationships(project, graph, nodeIds);
checkLiteralKeys(project, graph);
checkRetargetedCall(project, graph);
checkDependencyDiagnostics(project);
checkLineShift(project, symbols);
checkSignatureDiagnostics(project);

const results = [...cases.values()].map(({ name, passed, failures }) => ({
  name,
  status: failures.length ? "failed" : "passed",
  assertions: passed + failures.length,
  ...(failures.length && { error: failures.join("\n") }),
}));
const passed = [...cases.values()].reduce((sum, item) => sum + item.passed, 0);
const failures = [...cases.values()].flatMap(item => item.failures);
if (process.argv.includes("--json")) console.log(JSON.stringify(results));
else {
  for (const failure of failures) console.error("FAIL", failure);
  console.log(passed + " passed, " + failures.length + " failed (" + fixture.probes.length + " relationship probes)");
}
if (failures.length) process.exitCode = 1;
