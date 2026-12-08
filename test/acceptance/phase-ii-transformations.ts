import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../fixtures/run-cli.ts";
import { snapshotFixture } from "../fixtures/snapshot-fixture.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";
import { config, fn, symbol, transforms, type ExperimentCase } from "../fixtures/phase-ii-transformations.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const compiler = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));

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
  const result = runCli(compiler, path, ["--noEmit", "--pretty", "false", "--project", "tsconfig.json"], 20_000);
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

function verifyExperiment({
  name, baseline, modified, args, reportFields, introduced = [], resolved = [], shiftedDiagnostics = [], configText = config,
}: ExperimentCase) {
  using before = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-before-"));
  using after = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-after-"));
  writeFixtureFiles(before.path, { "tsconfig.json": configText, ...baseline });
  writeFixtureFiles(after.path, { "tsconfig.json": configText, ...baseline, ...modified });

  const disk = snapshotFixture(before.path);
  const result = runCli(cli, before.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
  assert.equal(result.status, 0, `${name}\n${result.stderr}`);
  assert.equal(result.stderr, "");
  const report: { introducedDiagnostics: Diagnostic[]; resolvedDiagnostics: Diagnostic[] } = JSON.parse(result.stdout);
  assert.partialDeepStrictEqual(report, { configPath: join(before.path, "tsconfig.json"), ...reportFields });
  const baselineCompiler = compilerDiagnostics(before.path);
  const modifiedCompiler = compilerDiagnostics(after.path);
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
  assert.deepEqual(snapshotFixture(before.path), disk, name);
}

for (const fixture of transforms) test(fixture.name, () => verifyExperiment(fixture));

function verifyRejection(
  name: string, files: Record<string, string>, args: string[], error: RegExp,
) {
  test(name, () => {
    using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-rejection-"));
    writeFixtureFiles(fixture.path, { "tsconfig.json": config, ...files });
    const disk = snapshotFixture(fixture.path);
    const result = runCli(cli, fixture.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, error, name);
    assert.equal(result.stdout, "", name);
    assert.deepEqual(snapshotFixture(fixture.path), disk, name);
  });
}

verifyRejection("an invalid parameter fragment", { "user.ts": fn }, [...symbol, "--parameters", "x: string) {}"],
  /must be a TypeScript parameter list/u);
verifyRejection("a nonexistent import location", { "user.ts": fn }, ["--remove-import", "user.ts:1:1"],
  /No static import starts at/u);
verifyRejection("an invalid property type fragment", { "user.ts": "export interface User {}" },
  ["--symbol", "interface:user.ts#User", "--interface-property", "id", "--property-type", "string; other: number"],
  /must be a single valid TypeScript property type/u);
verifyRejection("a rename that captures a caller without changing its type",
  { "user.ts": fn, "app.ts": "import { getUser } from './user';\nfunction call(findUser: () => string) { return getUser(); }" },
  [...symbol, "--rename", "findUser", "--mode", "coordinated"], /changes or conflicts with a binding/u);
const coordinatedMove = [...symbol, "--move-to", "destination.ts", "--mode", "coordinated"];
verifyRejection("a move into a destination name collision",
  { "user.ts": fn, "destination.ts": "export function getUser() {}" }, coordinatedMove, /already declares, imports, or exports/u);
verifyRejection("a move with a private dependency",
  { "user.ts": "const name = 'Ada';\nexport function getUser() { return name; }", "destination.ts": "export {};" },
  coordinatedMove, /private to the original module/u);

verifyRejection("selecting two transformations in one experiment", { "user.ts": fn },
  [...symbol, "--return-type", "number", "--delete-function"], /Select exactly one experiment transformation/u);
verifyRejection("requesting coordinated mode for a parameter edit", { "user.ts": fn },
  [...symbol, "--parameters", "", "--mode", "coordinated"], /with --rename or --move-to/u);
verifyRejection("a declaration edit without a symbol", { "user.ts": fn },
  ["--delete-function"], /requires --symbol/u);
verifyRejection("function deletion selects an interface", { "user.ts": "export interface User {}" },
  ["--symbol", "interface:user.ts#User", "--delete-function"], /top-level TypeScript function declaration/u);
verifyRejection("a return type change on an overloaded function",
  { "user.ts": "export function getUser(id: number): string;\nexport function getUser(id: number) { return String(id); }" },
  [...symbol, "--return-type", "number"], /requires a function with a single declaration/u);
verifyRejection("a return type fragment adds a declaration", { "user.ts": fn },
  [...symbol, "--return-type", "string { return 'Ada'; } function extra(): string"],
  /must be a single valid TypeScript return type/u);
verifyRejection("import removal also receives a symbol ID",
  { "user.ts": fn, "app.ts": "import './user';" },
  [...symbol, "--remove-import", "app.ts:1:1"], /selects its target by location/u);
verifyRejection("an interface property edit omits the type", { "user.ts": "export interface User {}" },
  ["--symbol", "interface:user.ts#User", "--interface-property", "id"], /requires --property-type/u);
verifyRejection("a rename uses an invalid identifier", { "user.ts": fn },
  [...symbol, "--rename", "get-user"], /requires a valid TypeScript identifier/u);
verifyRejection("a move targets a file outside the configured program", { "user.ts": fn },
  [...symbol, "--move-to", "missing.ts"], /requires an existing TypeScript module/u);
verifyRejection("a move targets a script with no module boundary",
  { "user.ts": fn, "destination.ts": "const internal = 1;" },
  [...symbol, "--move-to", "destination.ts"], /requires an existing TypeScript module/u);
verifyRejection("a cross-directory coordinated move contains a module-relative dynamic import",
  {
    "user.ts": "export function getUser() { return import('./data'); }",
    "data.ts": "export const user = 'Ada';",
    "feature/destination.ts": "export {};",
  },
  [...symbol, "--move-to", "feature/destination.ts", "--mode", "coordinated"], /cannot relocate imports/u);
