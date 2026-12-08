import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotFixture } from "../../fixtures/snapshot-fixture.ts";
import { transformations } from "./fixtures/cases.ts";
import type { ExperimentCase } from "./fixtures/experiment-case.ts";
import { createProjectPair, runBuiltProjectCommand, runCompiler } from "./project.ts";

interface Diagnostic {
  file: string;
  line: number;
  column: number;
  code: string;
  severity: string;
  message: string;
}

function diagnosticLocation({ file, line, column, code }: Diagnostic) {
  return `${file}(${line},${column}): ${code}`;
}

function compilerDiagnostics(path: string) {
  const result = runCompiler(path);
  assert.ok(result.status === 0 || result.status === 2, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  const diagnostics = new Map<string, Pick<Diagnostic, "severity" | "message">>();
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (!line.trim() || /^\s/u.test(line)) continue;
    const match = /^(.+\(\d+,\d+\)): (error|warning) (TS\d+): (.*)$/u.exec(line);
    assert.ok(match, `Unexpected compiler output: ${line}`);
    const [, location, severity, code, message] = match;
    const key = `${location}: ${code}`;
    assert.ok(!diagnostics.has(key), `Duplicate compiler diagnostic at ${key}`);
    diagnostics.set(key, { severity, message });
  }
  return diagnostics;
}

function assertDiagnosticDelta(
  diagnostics: Diagnostic[],
  expectedLocations: string[],
  compilerSnapshot: ReturnType<typeof compilerDiagnostics>,
) {
  assert.deepEqual(diagnostics.map(diagnosticLocation).sort(), [...expectedLocations].sort());
  for (const diagnostic of diagnostics) {
    const location = diagnosticLocation(diagnostic);
    assert.deepEqual({
      severity: diagnostic.severity,
      message: diagnostic.message.split(/\r?\n/u, 1)[0],
    }, compilerSnapshot.get(location), location);
  }
}

function verifyExperiment(experiment: ExperimentCase) {
  const { name, args, reportFields, introduced = [], resolved = [], shiftedDiagnostics = [] } = experiment;
  using project = createProjectPair(experiment);

  const disk = snapshotFixture(project.before);
  const result = runBuiltProjectCommand(project.before, "experiment", args);
  assert.equal(result.status, 0, `${name}\n${result.stderr}`);
  assert.equal(result.stderr, "");
  const report: { introducedDiagnostics: Diagnostic[]; resolvedDiagnostics: Diagnostic[] } = JSON.parse(result.stdout);
  assert.partialDeepStrictEqual(report, { configPath: project.configPath, ...reportFields });
  const baselineCompiler = compilerDiagnostics(project.before);
  const modifiedCompiler = compilerDiagnostics(project.after);
  assertDiagnosticDelta(report.introducedDiagnostics, introduced, modifiedCompiler);
  assertDiagnosticDelta(report.resolvedDiagnostics, resolved, baselineCompiler);
  const expectedCompiler = new Set(baselineCompiler.keys());
  for (const diagnostic of resolved) {
    assert.ok(expectedCompiler.delete(diagnostic), `${name}: baseline compiler report lacks ${diagnostic}`);
  }
  for (const [from, to] of shiftedDiagnostics) {
    assert.ok(expectedCompiler.delete(from), `${name}: baseline compiler report lacks ${from}`);
    expectedCompiler.add(to);
  }
  for (const diagnostic of introduced) expectedCompiler.add(diagnostic);
  assert.deepEqual(new Set(modifiedCompiler.keys()), expectedCompiler, name);
  assert.deepEqual(snapshotFixture(project.before), disk, name);
}

for (const experiment of transformations) test(experiment.name, () => verifyExperiment(experiment));
