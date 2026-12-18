import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { runCli } from "../fixtures/run-cli.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

const root = join(import.meta.dirname, "../..");
const cli = join(root, "dist/cli.js");

interface Recommendation {
  file: string;
  distance: number;
}

function query(dir: string, id: string, config = "tsconfig.json") {
  const result = runCli(cli, dir, ["-tests", "-project", config, "-symbol", id], 120_000);
  assert.equal(result.status, 0, result.stderr);
  const report: { tests: Recommendation[]; diagnostics?: unknown[] } = JSON.parse(result.stdout);
  assert.deepEqual(report.diagnostics ?? [], []);
  assert.equal(new Set(report.tests.map(t => t.file)).size, report.tests.length, "duplicate recommendation");
  return report.tests;
}

export function score(name: string, expected: string[], observed: string[]) {
  const reference = new Set(expected);
  const predictions = new Set(observed);
  const missed = expected.filter(file => !predictions.has(file));
  const unexpected = observed.filter(file => !reference.has(file));
  const correct = reference.size - missed.length;
  return {
    name, expected, observed, correct, missed, unexpected,
    precision: predictions.size ? correct / predictions.size : null,
    recall: reference.size ? correct / reference.size : null,
    passed: !missed.length && !unexpected.length,
  };
}

// Manually reviewed call sites, including the parameterised symlink test. Do not generate
// the expected set from the graph being measured.
function selfAnalysis() {
  const expected = [
    "analysis/graph/function-references", "analysis/graph/mdx", "analysis/graph/virtual-project",
    "analysis/relationships/calls/execution-owners", "analysis/relationships/electron-ipc",
    "analysis/relationships/types/explicit-types", "analysis/relationships/types/generic-call-dependencies",
    "analysis/relationships/types/heritage", "analysis/relationships/types/inferred-types",
    "analysis/relationships/typescript-imports", "analysis/relationships/typescript-jsx-dependencies",
    "analysis/relationships/typescript-tests", "analysis/relationships/values/bindings",
    "analysis/relationships/values/property-access", "analysis/relationships/values/static-keys",
    "analysis/typescript-impact", "graph/traversal/oracle", "graph/traversal/query-options",
    "graph/traversal/shortest-paths", "project/configuration",
  ].map(path => path + ".test.ts");
  const actual = query(root, "function:../src/graph/dependency-traversal.ts#findDependents", "test/tsconfig.json");
  return score("Metalmark direct findDependents tests", expected, actual.filter(t => t.distance === 1).map(t => t.file));
}

function mixedRunners() {
  using dir = createTempDirectory("accuracy-runners");
  const types = [
    "interface Register { (title: string, fn: () => void): void; skip: Register;",
    "  each(rows: number[]): (title: string, fn: (n: number) => void) => void; }",
    "export declare const test: Register;",
  ].join("\n");
  writeTypeScriptProject(dir.path, { compilerOptions: { strict: true, module: "nodenext", types: [] } }, {
    "node_modules/vitest/index.d.ts": types,
    "node_modules/@playwright/test/index.d.ts": types,
    "lib.ts": "export function read() { return 7; } export function other() { return 8; }",
    "helper.ts": 'import { read } from "./lib"; export function first() { return read(); } export function second() { return first(); }',
    "barrel.ts": 'export { read as load } from "./lib";',
    "table.test.ts": 'import { test as check } from "vitest"; import { load } from "./barrel"; check.each([1, 2])("runs", () => load());',
    "page.spec.ts": 'import * as p from "@playwright/test"; import { first } from "./helper"; p.test("page", () => first());',
    "nested.test.ts": 'import { test } from "vitest"; import { second } from "./helper"; test("depth", () => second());',
    "ignored.test.ts": [
      'import { test } from "vitest"; import { read, other } from "./lib";',
      'read(); test.skip("skip", () => read()); test("other", () => other());',
    ].join("\n"),
    "shadow.test.ts": 'import { read } from "./lib"; function test(fn: () => void) {} test(() => read());',
  });
  const result = query(dir.path, "function:lib.ts#read");
  return score("Mixed runners and shortest distances", ["table.test.ts:1", "page.spec.ts:2", "nested.test.ts:3"],
    result.map(t => t.file + ":" + t.distance));
}

function controlledEdits() {
  using dir = createTempDirectory("accuracy-edits");
  const source = "export function net() { return 2; } export function tax() { return 3; }";
  const checks = { net: 2, tax: 3, total: 5, receipt: 10, unrelated: 99 };
  const names = Object.keys(checks).map(name => name + ".test.ts");
  writeTypeScriptProject(dir.path, {
    compilerOptions: { module: "nodenext", types: [], noEmit: true, allowImportingTsExtensions: true },
  }, {
    "package.json": '{"type":"module"}',
    "runner.d.ts": 'declare module "node:test" { export function test(title: string, run: () => void): void; }',
    "rates.ts": source,
    "api.ts": [
      'import { net, tax } from "./rates.ts"; export { net, tax };',
      "export function total() { return net() + tax(); }",
      "export function receipt() { return total() * 2; }",
      "export function unrelated() { return 99; }",
    ].join("\n"),
    ...Object.fromEntries(Object.entries(checks).map(([name, value]) => [name + ".test.ts", [
      'import { test } from "node:test";',
      'import { ' + name + ' } from "./api.ts";',
      'test("result", () => { if (' + name + '() !== ' + value + ') throw new Error("changed result"); });',
    ].join("\n")])),
  });

  // Execute only the fixed benchmark files generated here. Every file must pass before mutation.
  function failures() {
    return names.filter(file => {
      const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], {
        cwd: dir.path, encoding: "utf8", timeout: 15_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      });
      if (result.error) throw result.error;
      if (result.status === 0) {
        assert.match(result.stdout, /# pass 1\b/u);
        return false;
      }
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stdout, /changed result/u);
      return true;
    });
  }
  assert.deepEqual(failures(), []);
  return ["net", "tax"].map((target, i) => {
    writeFixtureFiles(dir.path, { "rates.ts": source });
    const recommended = query(dir.path, "function:rates.ts#" + target).map(t => t.file);
    writeFixtureFiles(dir.path, { "rates.ts": source.replace("return " + (i + 2), "return 7") });
    const failed = failures();
    assert.deepEqual(failed, [target + ".test.ts", "total.test.ts", "receipt.test.ts"]);
    return score("Observed failures after changing " + target, failed, recommended);
  });
}

export function benchmarkAccuracy() {
  const cases = [selfAnalysis(), mixedRunners(), ...controlledEdits()];
  return { passed: cases.every(result => result.passed), cases };
}

if (import.meta.main) {
  const report = benchmarkAccuracy();
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}
