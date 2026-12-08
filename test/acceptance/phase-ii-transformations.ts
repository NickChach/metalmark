import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempDisposableSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";
import { config, fn, symbol, transforms, type ExperimentCase } from "../fixtures/phase-ii-transformations.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const compiler = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));

interface Diagnostic {
  file: string;
  line: number;
  column: number;
  code: string;
}

function diagnosticLocation({ file, line, column, code }: Diagnostic) {
  return `${file}(${line},${column}): ${code}`;
}

function compilerLocations(path: string) {
  const result = runCli(compiler, path, ["--noEmit", "--pretty", "false", "--project", "tsconfig.json"], 20_000);
  assert.ok(result.status === 0 || result.status === 2, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  const locations = new Set<string>();
  for (const line of result.stdout.split("\n")) {
    if (!line.trim() || /^\s/u.test(line)) continue;
    const match = /^(.+\(\d+,\d+\)): (?:error|warning) (TS\d+):/u.exec(line);
    assert.ok(match, `Unexpected compiler output: ${line}`);
    locations.add(`${match[1]}: ${match[2]}`);
  }
  return locations;
}

function verifyExperiment({
  name, baseline, modified, args, reportFields, introduced = [], resolved = [], shiftedDiagnostics = [], configText = config,
}: ExperimentCase) {
  using before = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-before-"));
  using after = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-after-"));
  writeFixtureFiles(before.path, { "tsconfig.json": configText, ...baseline });
  writeFixtureFiles(after.path, { "tsconfig.json": configText, ...baseline, ...modified });

  const entries = readdirSync(before.path, { recursive: true }).sort();
  const result = runCli(cli, before.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
  assert.equal(result.status, 0, `${name}\n${result.stderr}`);
  assert.equal(result.stderr, "");
  const report: { introducedDiagnostics: Diagnostic[]; resolvedDiagnostics: Diagnostic[] } = JSON.parse(result.stdout);
  assert.partialDeepStrictEqual(report, { configPath: join(before.path, "tsconfig.json"), ...reportFields });
  assert.deepEqual(report.introducedDiagnostics.map(diagnosticLocation).sort(), introduced.sort(), name);
  assert.deepEqual(report.resolvedDiagnostics.map(diagnosticLocation).sort(), resolved.sort(), name);

  const expectedCompiler = compilerLocations(before.path);
  const modifiedCompiler = compilerLocations(after.path);
  for (const diagnostic of resolved) {
    assert.ok(expectedCompiler.delete(diagnostic), `${name}: baseline compiler report lacks ${diagnostic}`);
  }
  for (const [from, to] of shiftedDiagnostics) {
    assert.ok(expectedCompiler.delete(from), `${name}: baseline compiler report lacks ${from}`);
    expectedCompiler.add(to);
  }
  for (const diagnostic of introduced) expectedCompiler.add(diagnostic);
  assert.deepEqual(modifiedCompiler, expectedCompiler, name);
  assert.deepEqual(readdirSync(before.path, { recursive: true }).sort(), entries, name);
  for (const [file, text] of Object.entries({ "tsconfig.json": configText, ...baseline })) {
    assert.deepEqual(readFileSync(join(before.path, file)), Buffer.from(text), `${name}: modified ${file} on disk`);
  }
}

for (const fixture of transforms) test(fixture.name, () => verifyExperiment(fixture));

function verifyRejection(
  name: string, files: Record<string, string>, args: string[], error: RegExp,
) {
  test(name, () => {
    using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-rejection-"));
    writeFixtureFiles(fixture.path, { "tsconfig.json": config, ...files });
    const entries = readdirSync(fixture.path, { recursive: true }).sort();
    const result = runCli(cli, fixture.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, error, name);
    assert.equal(result.stdout, "", name);
    assert.deepEqual(readdirSync(fixture.path, { recursive: true }).sort(), entries, name);
    for (const [file, text] of Object.entries({ "tsconfig.json": config, ...files })) {
      assert.deepEqual(readFileSync(join(fixture.path, file)), Buffer.from(text), `${name}: modified ${file} on disk`);
    }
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
