import assert from "node:assert/strict";
import { readFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const compiler = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
const config = '{"compilerOptions":{"strict":true,"module":"esnext"},"include":["**/*.ts"]}';

interface ExperimentCase {
  name: string;
  baseline: Record<string, string>;
  modified: Record<string, string>;
  args: string[];
  introduced?: string[];
  resolved?: string[];
  shiftedDiagnostics?: [before: string, after: string][];
  configText?: string;
}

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
  name, baseline, modified, args, introduced = [], resolved = [], shiftedDiagnostics = [], configText = config,
}: ExperimentCase) {
  using before = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-before-"));
  using after = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-after-"));
  writeFixtureFiles(before.path, { "tsconfig.json": configText, ...baseline });
  writeFixtureFiles(after.path, { "tsconfig.json": configText, ...baseline, ...modified });

  const result = runCli(cli, before.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
  assert.equal(result.status, 0, `${name}\n${result.stderr}`);
  assert.equal(result.stderr, "");
  const report: { introducedDiagnostics: Diagnostic[]; resolvedDiagnostics: Diagnostic[] } = JSON.parse(result.stdout);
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
  for (const [file, text] of Object.entries({ "tsconfig.json": configText, ...baseline })) {
    assert.deepEqual(readFileSync(join(before.path, file)), Buffer.from(text), `${name}: modified ${file} on disk`);
  }
  console.log(`Passed ${name}`);
}

const fn = "export function getUser(): string {\n  return 'Ada';\n}";
const remaining = "export const unrelated: number = 'broken';";
const symbol = ["--symbol", "function:user.ts#getUser"];
const transforms: ExperimentCase[] = [
  {
    name: "return type",
    baseline: { "user.ts": fn, "app.ts": "import { getUser } from './user';\ngetUser().toUpperCase();" },
    modified: { "user.ts": fn.replace("string", "string | null") },
    args: [...symbol, "--return-type", "string | null"],
    introduced: ["app.ts(2,1): TS2531"],
  },
  {
    name: "function deletion with a shifted baseline error",
    baseline: { "user.ts": fn + "\n" + remaining, "app.ts": "import { getUser } from './user';\ngetUser();" },
    modified: { "user.ts": "\n" + remaining },
    args: [...symbol, "--delete-function"],
    introduced: ["app.ts(1,10): TS2305"],
    shiftedDiagnostics: [["user.ts(4,14): TS2322", "user.ts(2,14): TS2322"]],
  },
  {
    name: "required parameter",
    baseline: { "user.ts": fn, "app.ts": "import { getUser } from './user';\ngetUser();" },
    modified: { "user.ts": fn.replace("()", "(id: string)") },
    args: [...symbol, "--parameters", "id: string"],
    introduced: ["app.ts(2,1): TS2554"],
  },
  {
    name: "required interface property",
    baseline: {
      "user.ts": "export interface User {}",
      "app.ts": "import { User } from './user';\nclass Person implements User {}",
    },
    modified: { "user.ts": "export interface User {\n  \"id\": string;\n}" },
    args: ["--symbol", "interface:user.ts#User", "--interface-property", "id", "--property-type", "string"],
    introduced: ["app.ts(2,7): TS2420"],
  },
  {
    name: "existing readonly optional interface property",
    baseline: {
      "user.ts": "export interface User { readonly id?: number }",
      "app.ts": "import type { User } from './user';\nexport const user: User = { id: 'Ada' };",
    },
    modified: { "user.ts": "export interface User { readonly id?: string }" },
    args: ["--symbol", "interface:user.ts#User", "--interface-property", "id", "--property-type", "string"],
    resolved: ["app.ts(2,29): TS2322"],
  },
  {
    name: "one of two static imports from the same module",
    baseline: {
      "user.ts": fn + "\nexport const existing = 1;",
      "app.ts": "import { getUser } from './user';\nimport { existing } from './user';\ngetUser();\nexisting;",
    },
    modified: { "app.ts": "\nimport { existing } from './user';\ngetUser();\nexisting;" },
    args: ["--remove-import", "app.ts:1:1"],
    introduced: ["app.ts(3,1): TS2304"],
  },
  {
    name: "isolated rename",
    baseline: { "user.ts": fn, "app.ts": "import { getUser } from './user';\ngetUser();" },
    modified: { "user.ts": fn.replace("getUser", "findUser") },
    args: [...symbol, "--rename", "findUser"],
    introduced: ["app.ts(1,10): TS2305"],
  },
  {
    name: "coordinated rename through aliases and a barrel",
    baseline: {
      "user.ts": fn,
      "index.ts": "export { getUser } from './user';",
      "app.ts": [
        "import { getUser, getUser as localName } from './index';",
        "import * as users from './index';",
        "getUser(); localName(); users.getUser(); users['getUser']();",
        "const options = { getUser };",
        "function local(getUser: () => void) { getUser(); }",
      ].join("\n"),
    },
    modified: {
      "user.ts": fn.replace("getUser", "findUser"),
      "index.ts": "export { findUser } from './user';",
      "app.ts": [
        "import { findUser, findUser as localName } from './index';",
        "import * as users from './index';",
        "findUser(); localName(); users.findUser(); users['findUser']();",
        "const options = { getUser: findUser };",
        "function local(getUser: () => void) { getUser(); }",
      ].join("\n"),
    },
    args: [...symbol, "--rename", "findUser", "--mode", "coordinated"],
  },
  {
    name: "coordinated rename with several edits before an existing diagnostic",
    baseline: {
      "user.ts": fn,
      "app.ts": "import { getUser } from './user';\ngetUser(); getUser(); const unrelated: number = 'broken';",
    },
    modified: {
      "user.ts": fn.replace("getUser", "findUser"),
      "app.ts": "import { findUser } from './user';\nfindUser(); findUser(); const unrelated: number = 'broken';",
    },
    args: [...symbol, "--rename", "findUser", "--mode", "coordinated"],
    shiftedDiagnostics: [["app.ts(2,29): TS2322", "app.ts(2,31): TS2322"]],
  },
  {
    name: "isolated move between modules",
    baseline: {
      "user.ts": fn + "\nexport const existing = 1;",
      "destination.ts": "export {};",
      "app.ts": "import { getUser } from './user';\ngetUser();",
    },
    modified: {
      "user.ts": "\nexport const existing = 1;",
      "destination.ts": "export {};\n\n" + fn + "\n",
    },
    args: [...symbol, "--move-to", "destination.ts"],
    introduced: ["app.ts(1,10): TS2305"],
  },
  {
    name: "coordinated move across directories with an imported type and a barrel",
    configText: config.replace('"strict":true', '"strict":true,"noUnusedLocals":true'),
    baseline: {
      "data/model.ts": "export interface User { name: string }",
      "user.ts": [
        "import type { User } from './data/model';",
        "export function getUser(): User { return { name: 'Ada' }; }",
        "export const existing = 1;",
      ].join("\n"),
      "feature/destination.ts": "export {};",
      "index.ts": "export { getUser as lookup, existing } from './user';",
      "app.ts": [
        "import { lookup, existing } from './index';",
        "import { getUser as direct, existing as original } from './user';",
        "import * as users from './user';",
        "lookup().name; direct().name; users.getUser().name; existing; original;",
      ].join("\n"),
    },
    modified: {
      "user.ts": [
        "import { getUser } from './feature/destination';",
        "export { getUser };",
        "export const existing = 1;",
      ].join("\n"),
      "feature/destination.ts": [
        "export {};",
        "",
        "import type { User } from '../data/model';",
        "",
        "export function getUser(): User { return { name: 'Ada' }; }",
      ].join("\n"),
      "index.ts": [
        "export { existing } from './user';",
        "export { getUser as lookup } from './feature/destination';",
      ].join("\n"),
      "app.ts": [
        "import { lookup, existing } from './index';",
        "import { existing as original } from './user';",
        "import { getUser as direct } from './feature/destination';",
        "import * as users from './user';",
        "lookup().name; direct().name; users.getUser().name; existing; original;",
      ].join("\n"),
    },
    args: [...symbol, "--move-to", "feature/destination.ts", "--mode", "coordinated"],
  },
];
for (const test of transforms) verifyExperiment(test);

function verifyRejection(
  name: string, files: Record<string, string>, args: string[], error: RegExp,
) {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-transform-rejection-"));
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, ...files });
  const result = runCli(cli, fixture.path, ["experiment", "--project", "tsconfig.json", ...args], 20_000);
  assert.equal(result.status, 1, name);
  assert.match(result.stderr, error, name);
  assert.equal(result.stdout, "", name);
  for (const [file, text] of Object.entries({ "tsconfig.json": config, ...files })) {
    assert.deepEqual(readFileSync(join(fixture.path, file)), Buffer.from(text), `${name}: modified ${file} on disk`);
  }
  console.log(`Passed ${name}`);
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
