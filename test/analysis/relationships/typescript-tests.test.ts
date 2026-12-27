import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { testsForSymbols } from "../../../src/analysis/test-prioritisation.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

test("traces direct calls in Vitest callbacks to test files through impact", () => {
  using fixture = createTempDirectory("tests");
  const testPath = "test/cart.test.ts";
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: [testPath, "test/unrelated.test.ts"],
  }, {
    "node_modules/vitest/package.json": '{ "name": "vitest", "types": "./index.d.ts" }',
    "node_modules/vitest/index.d.ts": [
      "type Callback = () => void | Promise<void>;",
      "interface Register {",
      "  (name: string, callback: Callback): void;",
      "  (name: string, options: { timeout: number }, callback: Callback): void;",
      "  only: Register;",
      "  skip: Register;",
      "}",
      "export declare const test: Register, it: Register, describe: Register;",
      "export declare function expect(value: unknown): void;",
    ].join("\n"),
    "cart.ts": [
      "export function total() { return 1; }",
      "export function unused() {}",
      "export class Cart { add() {} }",
    ].join("\n"),
    "barrel.ts": 'export { total as calculateTotal, unused, Cart } from "./cart";',
    [testPath]: [
      'import { test as check } from "vitest";',
      'import * as runner from "vitest";',
      'import { calculateTotal as total, unused, Cart } from "../barrel";',
      "unused();",
      'runner.describe("cart", () => {',
      '  check("totals", () => {',
      "    runner.expect(total()); total();",
      "    const uncalled = () => unused();",
      "    new Cart().add();",
      "  });",
      '  runner.it.only("async totals", { timeout: 1000 }, async () => {',
      "    total();",
      "  });",
      '  check.skip("skipped", () => unused());',
      "  {",
      "    const check = (_title: string, _run: () => void) => {};",
      '    check("shadowed", () => unused());',
      "  }",
      "});",
      'runner.describe.skip("skipped suite", () => check("nested", () => unused()));',
    ].join("\n"),
    "test/unrelated.test.ts": [
      'import { unused } from "../cart";',
      "function test(_title: string, _run: () => void) {}",
      'test("local helper", () => unused());',
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath);
  const testFile = `file:${testPath}`;
  const target = "function:cart.ts#total";
  const testsTotal = {
    from: testFile,
    kind: "TESTS",
    to: target,
    evidence: [
      { file: testPath, line: 7, column: 19 },
      { file: testPath, line: 7, column: 29 },
      { file: testPath, line: 12, column: 5 },
    ],
  };
  expect(graph.edges.filter(({ kind }) => kind === "TESTS")).toEqual([
    {
      from: testFile,
      kind: "TESTS",
      to: "class:cart.ts#Cart",
      evidence: [{ file: testPath, line: 9, column: 5 }],
    },
    testsTotal,
    {
      from: testFile,
      kind: "TESTS",
      to: "method:cart.ts#Cart%23add",
      evidence: [{ file: testPath, line: 9, column: 5 }],
    },
  ]);
  expect(findDependents(graph, [target], undefined, { edgeKinds: new Set(["TESTS"]) })).toEqual({
    targetIds: [target],
    dependents: [{ id: testFile, targetId: target, distance: 1, path: [testsTotal] }],
  });
});

test("recognizes default and namespace node:test imports without treating hooks as tests", () => {
  using fixture = createTempDirectory("node-test-imports");
  const testPath = "format.test.ts";
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "Node16", types: [] },
    files: ["ambient.d.ts", testPath],
  }, {
    "ambient.d.ts": [
      'declare module "node:test" {',
      "  type Register = (name: string, callback: () => void) => void;",
      "  const test: Register & { only: Register; skip: Register };",
      "  export default test;",
      "  export const describe: Register, it: typeof test;",
      "  export function before(callback: () => void): void;",
      "}",
    ].join("\n"),
    "format.ts": "export function format() { return 'formatted'; }",
    [testPath]: [
      'import check from "node:test";',
      'import * as runner from "node:test";',
      'import { format } from "./format";',
      'check("default import", () => format());',
      'runner.describe("format", () => {',
      '  runner.it.only("namespace import", () => format());',
      '  runner.it.skip("skipped test", () => format());',
      "  runner.before(() => format());",
      "});",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(({ kind }) => kind === "TESTS")).toEqual([{
    from: `file:${testPath}`,
    kind: "TESTS",
    to: "function:format.ts#format",
    evidence: [
      { file: testPath, line: 4, column: 31 },
      { file: testPath, line: 6, column: 44 },
    ],
  }]);
});

test("discovers suites on a node:test default import and ignores a shadowed binding", () => {
  using fixture = createTempDirectory("node-default-suite");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "Node16", types: [] },
  }, {
    "ambient.d.ts": [
      'declare module "node:test" {',
      "  type Register = (name: string, callback: () => void) => void;",
      "  const test: Register & { describe: Register & { only: Register } };",
      "  export default test;",
      "}",
    ].join("\n"),
    "suite.test.ts": [
      'import check from "node:test";',
      "function run() {}",
      'check.describe("suite", () => check("nested", () => run()));',
      'check.describe.only("only", () => check("nested", () => run()));',
      'import register from "node:test";',
      '{ const check = { describe(_name: string, _fn: () => void) {} };',
      '  check.describe("local", () => register("ignored", () => run())); }',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(edge => edge.kind === "TESTS").map(edge =>
    [edge.to, edge.evidence.map(site => site.line)])).toEqual([["function:suite.test.ts#run", [3, 4]]]);
});

test("excludes literal skip options on tests, suites, Node subtests and Vitest tables", () => {
  using fixture = createTempDirectory("skip-options");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "esnext", moduleResolution: "bundler", types: [], strict: true },
  }, {
    "ambient.d.ts": [
      'declare module "node:test" {',
      "  type Run = (t: { test: Register }) => void;",
      "  type Options = { skip?: boolean | string };",
      "  interface Register { (title: string, fn: Run): void; (title: string, opts: Options, fn: Run): void; (opts: Options, fn: Run): void; }",
      "  export const test: Register, describe: Register;",
      "}",
    ].join("\n"),
    "node.test.ts": [
      'import { test, describe } from "node:test";',
      "function run() {}",
      'test("disabled", { skip: true }, () => run());',
      'test({ skip: "reason" }, () => run());',
      'describe("disabled", { skip: "reason" }, () => test("nested", () => run()));',
      'test("parent", t => t.test("disabled", { skip: true }, () => run()));',
      'test("enabled", { skip: false }, () => run());',
    ].join("\n"),
    "node_modules/vitest/index.d.ts": [
      "interface Register { (title: string, fn: () => void): void;",
      "  (title: string, opts: { skip?: boolean }, fn: () => void): void;",
      "  each(rows: number[]): Register; }",
      "export declare const test: Register, describe: Register;",
    ].join("\n"),
    "vitest.test.ts": [
      'import { test, describe } from "vitest";',
      "function run() {}",
      'test("disabled", { skip: true }, () => run());',
      'describe("disabled", { skip: true }, () => test("nested", () => run()));',
      'test.each([1])("disabled", { ["skip"]: true as const }, () => run());',
      'test("enabled", { skip: false }, () => run());',
      'declare const options: { skip?: boolean };',
      'test("unknown", { skip: true, ...options }, () => run());',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(edge => edge.kind === "TESTS").map(edge =>
    [edge.to, edge.evidence.map(site => site.line)])).toEqual([
    ["function:node.test.ts#run", [7]],
    ["function:vitest.test.ts#run", [6, 8]],
  ]);
});

test("prioritises tests constructing an indexed property through a static key", () => {
  using fixture = createTempDirectory("property-constructor");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, module: "Node16", types: [] },
  }, {
    "ambient.d.ts": 'declare module "node:test" { export function test(name: string, run: () => void): void }',
    "services.ts": "export class Service {}\nexport const registry = { Service };",
    "services.test.ts": [
      'import { test } from "node:test";',
      'import { registry } from "./services";',
      'test("direct", () => { new registry.Service(); });',
      'test("literal", () => { new registry["Service"](); });',
      'const key = "Service";',
      'test("constant", () => { new registry[key](); });',
    ].join("\n"),
  });
  const property = "property:services.ts#registry.Service";
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  for (const kind of ["CALLS", "TESTS"]) {
    const edges = graph.edges.filter(edge => edge.kind === kind && edge.to === property);
    expect(edges.flatMap(edge => edge.evidence.map(site => site.line))).toEqual([3, 4, 6]);
  }
  const { tests } = testsForSymbols(config, ["class:services.ts#Service"]);
  expect(tests.map(t => [t.file, t.distance])).toEqual([["services.test.ts", 2]]);
  expect(tests[0].reasons[0].path.map(edge => edge.to)).toEqual([property, "class:services.ts#Service"]);
});

test("excludes skipped node:test descendants at each depth without suppressing unrelated receivers", () => {
  using fixture = createTempDirectory("nested-subtests");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, module: "Node16", types: [] },
  }, {
    "ambient.d.ts": [
      'declare module "node:test" {',
      "  type Run = (t: { test: typeof test }) => void;",
      "  export function test(name: string, run: Run): void;",
      "  export function test(name: string, options: { skip: boolean | string }, run: Run): void;",
      "}",
    ].join("\n"),
    "nested.test.ts": [
      'import { test } from "node:test";',
      "function hit() {}",
      'test("root", t => t.test("child", sub => {',
      '  sub.test("disabled", { skip: true }, () => hit());',
      '  sub.test("active", inner => {',
      '    inner.test("disabled", { skip: "reason" }, () => hit());',
      '    inner.test("enabled", { skip: false }, () => hit());',
      '    { const inner = { test: (_opts: unknown, run: () => void) => run() }; inner.test({ skip: true }, () => hit()); }',
      "  });",
      "}));",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const tests = graph.edges.filter(edge => edge.kind === "TESTS" && edge.to === "function:nested.test.ts#hit");
  expect(tests.flatMap(edge => edge.evidence.map(site => site.line))).toEqual([7, 8]);
});

test("tracks callback-only node:test registrations through impact", () => {
  using fixture = createTempDirectory("node-test-callback-only");
  const testPath = "format.test.ts";
  const anonymousCase = "test(() => format());";
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "Node16", types: [] },
    files: ["ambient.d.ts", testPath],
  }, {
    "ambient.d.ts": [
      'declare module "node:test" {',
      "  export function test(callback: () => void): void;",
      "  export function test(name: string, callback: () => void): void;",
      "}",
    ].join("\n"),
    "format.ts": "export function format() {}\nexport function unused() {}",
    [testPath]: [
      'import { test } from "node:test";',
      'import { format, unused } from "./format";',
      anonymousCase,
      'test("named callback", unused);',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const target = "function:format.ts#format";
  const relationship = {
    from: `file:${testPath}`, kind: "TESTS", to: target,
    evidence: [{ file: testPath, line: 3, column: anonymousCase.indexOf("format()") + 1 }],
  };
  expect(graph.edges.filter(({ kind }) => kind === "TESTS")).toEqual([relationship]);
  expect(findDependents(graph, [target], undefined, { edgeKinds: new Set(["TESTS"]) }).dependents).toEqual([
    { id: `file:${testPath}`, targetId: target, distance: 1, path: [relationship] },
  ]);
});

test("tracks Playwright helpers through inline tests and suites", () => {
  using fixture = createTempDirectory("playwright-tests");
  const testPath = "desktop.e2e.ts";
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "ESNext", moduleResolution: "bundler", types: [] },
    files: [testPath],
  }, {
    "node_modules/@playwright/test/package.json": '{ "name": "@playwright/test", "types": "./index.d.ts" }',
    "node_modules/@playwright/test/index.d.ts": [
      "type Callback = () => void | Promise<void>;",
      "interface Suite { (title: string, run: Callback): void; only: Suite; }",
      "interface Test extends Suite { describe: Suite; beforeEach(run: Callback): void; }",
      "export declare const test: Test;",
    ].join("\n"),
    "fixture.ts": "export function readState() {}",
    [testPath]: [
      'import { test as check } from "@playwright/test";',
      'import * as runner from "@playwright/test";',
      'import { readState } from "./fixture";',
      'check.describe.only("desktop", () => {',
      '  check("reads state", async () => {',
      '    const read = () => readState();',
      '    await Promise.resolve().then(() => readState());',
      '    read();',
      '  });',
      '  check.beforeEach(() => readState());',
      '});',
      'runner.test.only("namespace", () => readState());',
      '{ const check = (_title: string, _run: () => void) => {}; check("shadowed", () => readState()); }',
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(({ kind }) => kind === "TESTS")).toEqual([{
    from: `file:${testPath}`,
    kind: "TESTS",
    to: "function:fixture.ts#readState",
    evidence: [
      { file: testPath, line: 6, column: 24 },
      { file: testPath, line: 7, column: 40 },
      { file: testPath, line: 12, column: 37 },
    ],
  }, {
    from: `file:${testPath}`, kind: "TESTS", to: `variable:${testPath}#<file>::read`,
    evidence: [{ file: testPath, line: 8, column: 5 }],
  }]);
});

test("discovers Vitest tables, nested parameterised suites and inline assertions without executing data or skipped bodies", () => {
  using fixture = createTempDirectory("vitest-tables");
  const file = "rates.test.ts";
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, module: "esnext", moduleResolution: "bundler", types: [] },
  }, {
    "node_modules/vitest/index.d.ts": [
      "interface Register {",
      "  (title: string, run: () => void): void;",
      "  each(rows: readonly unknown[]): Register; for(rows: readonly unknown[]): Register;",
      "  only: Register; skip: Register; concurrent: Register; sequential: Register; fails: Register;",
      "}",
      "export declare const it: Register, describe: Register;",
      "export declare function expect(callback: () => void): { toThrow(): void };",
    ].join("\n"),
    "rates.ts": "export function read() {} export function unused() {}",
    [file]: [
      'import * as runner from "vitest";',
      'import { read, unused } from "./rates";',
      'runner.describe.each([1])("rates", () => {',
      '  runner.it.only.each([unused()])("only", () => read());',
      '  runner.it.concurrent.for([1])("table", () => read());',
      '  runner.it.sequential("assertion", () => runner.expect(() => read()).toThrow());',
      '  runner.it.fails("expected failure", () => read());',
      '  runner.it["each"]([1])("literal", () => read());',
      '  runner.it.each`row`("tag", () => read());',
      '  runner.it.skip.each([1])("skip", () => unused());',
      '});',
      'runner.describe.skip.each([1])("skipped", () => runner.it("nested", () => unused()));',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const tests = graph.edges.filter(edge => edge.kind === "TESTS");
  expect(tests.map(edge => [edge.from, edge.to])).toEqual([["file:rates.test.ts", "function:rates.ts#read"]]);
  expect(tests[0].evidence.map(site => site.line)).toEqual([4, 5, 6, 7, 8, 9]);
});

test("keeps modifiers and registration factories local to each imported runner", () => {
  using fixture = createTempDirectory("mixed-runners");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "esnext", moduleResolution: "bundler", types: [] },
  }, {
    "node_modules/vitest/index.d.ts": "export declare const test: any;",
    "node_modules/@playwright/test/index.d.ts": "export declare const test: any;",
    "node.d.ts": 'declare module "node:test" { export const test: any }',
    "mixed.test.ts": [
      'import { test as unit } from "vitest";',
      'import * as browser from "@playwright/test";',
      'import { test as node } from "node:test";',
      "function run() {}",
      'unit.concurrent.each([1])("unit", () => run());',
      'browser.test.describe.only("suite", () => browser.test("page", () => run()));',
      'node.only(() => run());',
      'browser.test.concurrent("unsupported", () => run());',
      'node.each([1])("unsupported", () => run());',
      'unit.describe("unsupported", () => unit("nested", () => run()));',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const tests = graph.edges.filter(edge => edge.kind === "TESTS");
  expect(tests.map(edge => [edge.to, edge.evidence.map(site => site.line)])).toEqual([
    ["function:mixed.test.ts#run", [5, 6, 7]],
  ]);
});

test("excludes skipped imported node:test registrations inside an active test", () => {
  using fixture = createTempDirectory("nested-imported-tests");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: { module: "Node16", types: [] } }, {
    "ambient.d.ts": 'declare module "node:test" { export const test: any; export default test }',
    "nested.test.ts": [
      'import test, { test as child } from "node:test";',
      'import * as runner from "node:test";',
      "function skipped() {}",
      "function active() {}",
      'test("parent", async () => {',
      '  await test.skip("disabled", () => skipped());',
      '  await child("disabled", { skip: true }, () => skipped());',
      '  await runner.test("disabled", { skip: "reason" }, () => skipped());',
      '  await child("enabled", { skip: false }, (t: any) => {',
      '    t.test("disabled", { skip: true }, () => skipped());',
      '    active();',
      "  });",
      "  { const test = { skip: (run: () => void) => run() }; test.skip(() => active()); }",
      "});",
    ].join("\n"),
  });
  const report = testsForSymbols(config, ["function:nested.test.ts#skipped", "function:nested.test.ts#active"]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.tests.flatMap(t => t.reasons.map(r => [r.targetId, r.path[0].evidence.map(e => e.line)])))
    .toEqual([["function:nested.test.ts#active", [11, 13]]]);
});

test("prioritises node:test suite aliases and excludes skipped suites", () => {
  using fixture = createTempDirectory("node-suites");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: { types: [] } }, {
    "node.d.ts": 'declare module "node:test" { export const suite: any, it: any, test: any; export default test }',
    "work.test.ts": [
      'import test, { suite as group, it } from "node:test";',
      'import * as runner from "node:test";',
      "function named() {} function member() {} function namespace() {} function skipped() {}",
      'group("named", () => it("case", () => named()));',
      'test.suite("member", () => it("case", () => member()));',
      'runner.suite.only("namespace", () => it("case", () => namespace()));',
      'group.skip("skipped", () => it("case", () => skipped()));',
    ].join("\n"),
  });
  const ids = ["member", "named", "namespace", "skipped"].map(name => "function:work.test.ts#" + name);
  const report = testsForSymbols(config, ids);
  expect(report.diagnostics).toBeUndefined();
  expect(report.tests.flatMap(file => file.reasons.map(reason => reason.targetId))).toEqual(ids.slice(0, 3));
});
