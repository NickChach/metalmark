import { expect, test } from "vitest";
import { graphReport } from "../../../../src/analysis/graph/typescript-graph.ts";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

const config = { compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", types: ["node"] } };
const dependencies = {
  "node_modules/@types/node/index.d.ts": [
    'declare module "node:path" { namespace path { function join(...parts: string[]): string } export = path }',
    'declare module "path" { import path = require("node:path"); export = path }',
  ].join("\n"),
  "node_modules/catalog/package.json": '{"name":"catalog","types":"index.d.ts"}',
  "node_modules/catalog/index.d.ts": "export declare function lookup(): void; export interface API { lookup(): void }",
};

test("distinguishes verified library values, injected signatures, unresolved names and unsupported scopes", () => {
  using dir = createTempDirectory("call-destination");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "barrel.ts": 'export { join as combine } from "node:path"; export { lookup as find } from "catalog";',
    "main.ts": [
      'import { join as concatenate } from "node:path";',
      'import * as paths from "path";',
      'import { lookup, type API } from "catalog";',
      'import { combine, find } from "./barrel";',
      "function local() {}",
      'function use(cb: typeof lookup, injected: Pick<Array<number>, "map">, api: API, key: string, dict: Record<string, typeof local>) {',
      "  JSON.stringify(1);",
      "  parseInt('1');",
      "  [1].map(n => n);",
      "  'x'.toUpperCase();",
      "  new Map();",
      "  concatenate('a');",
      "  paths.join('b');",
      "  combine('c');",
      "  lookup();",
      "  const copy = find; copy();",
      "  cb();",
      "  injected.map(n => n);",
      "  api.lookup();",
      "  dict[key]();",
      "  const other = { service: { run() { local(); Math.random(); } } };",
      "  missing();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics?.map(d => d.code)).toEqual(["TS2304"]);
  const sites = result.unresolvedCalls!;
  expect(sites.map(s => [s.line, s.destination])).toEqual([
    ...[7, 8, 9, 10, 11].map(line => [line, "standard-library"]),
    ...[12, 13, 14].map(line => [line, "node-builtin"]),
    [15, "external-dependency"], [16, "external-dependency"],
    ...[17, 18, 19, 20].map(line => [line, "dynamic"]),
    [21, "project-local"], [21, "standard-library"], [22, "unknown"],
  ]);
  expect(sites[5].evidence).toEqual({ basis: "module-export", module: "node:path" });
  expect(sites[8].evidence).toEqual({ basis: "module-export", module: "catalog", package: "catalog" });
  expect(sites.slice(-3, -1).map(s => s.reason)).toEqual(["unsupported-scope", "unsupported-scope"]);
  expect(sites.at(-3)?.evidence?.declaration).toEqual({ file: "main.ts", line: 5, column: 10 });
  expect(result.calls).toEqual([]);
  const graph = graphReport(path, true);
  expect(graph.unresolved?.flatMap(s => {
    if (s.kind !== "CALLS") return [];
    const { kind, from, ...site } = s;
    return [site];
  })).toEqual(sites);
  expect(graphReport(path).edges).toEqual(graph.edges);
}, 15000);

test("tracks stored, destructured, recursive and shadowed callables without guessing mutable or ambiguous targets", () => {
  using dir = createTempDirectory("call-alias");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "lib.ts": "export function parseInt() {}",
    "barrel.ts": 'export { parseInt as join } from "./lib";',
    "main.ts": [
      'import * as ns from "./barrel";',
      "class A { map() {} } class B { map() {} }",
      "function outer(receiver: A | B, cb: typeof ns.join) {",
      "  const first = ns.join, second = first; second();",
      "  const { join: stored } = ns; stored();",
      "  function nested() { nested(); }",
      "  nested();",
      "  const service = { map() {}, join: () => 1 };",
      "  const method = service.map; method();",
      "  const { join } = service; join();",
      "  { const parseInt = () => 1; parseInt(); }",
      "  { const parseInt = () => 2; parseInt(); }",
      "  let mutable = ns.join; mutable = cb; mutable();",
      "  receiver.map();",
      "  const injected = cb; injected();",
      "  const namespace = ns; namespace.join();",
      "  const choose = cb ?? ns.join; choose();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([
    [4, "function:lib.ts#parseInt"], [5, "function:lib.ts#parseInt"],
    [6, "function:main.ts#outer::nested"], [7, "function:main.ts#outer::nested"],
    [9, "method:main.ts#outer::service.map"], [10, "property:main.ts#outer::service.join"],
    [11, "variable:main.ts#outer::parseInt"], [12, "variable:main.ts#outer::parseInt%232"],
    [16, "function:lib.ts#parseInt"], [6, "function:main.ts#outer::nested"],
  ]);
  expect(result.calls.at(-1)?.callerId).toBe("function:main.ts#outer::nested");
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination, s.evidence?.basis])).toEqual([
    [13, "dynamic", "runtime-value"], [14, "dynamic", "ambiguous-receiver"], [15, "dynamic", "parameter"],
    [17, "dynamic", "runtime-value"],
  ]);
});

test("keeps chained UTF-16 ranges separate and ignores a callback's library signature", () => {
  using dir = createTempDirectory("call-ranges");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": 'function f(create: () => typeof parseInt) {\n  "😀"; create()("1");\n}',
  });
  const { unresolvedCalls } = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(unresolvedCalls?.map(s => [s.line, s.column, s.endLine, s.endColumn, s.destination])).toEqual([
    [2, 9, 2, 22, "dynamic"], [2, 9, 2, 17, "dynamic"],
  ]);
});

test("links base constructors and returned methods, preserving ambiguous alternatives", () => {
  using dir = createTempDirectory("call-return");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "class Base {}",
      "class Child extends Base { constructor() { super(); } }",
      "function factory() { return { run() {} }; }",
      "factory().run();",
      "function choose(b: boolean) { if (b) return { run() {} }; return { run() {} }; }",
      "choose(true).run();",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([
    [2, "class:main.ts#Base"], [4, "method:main.ts#factory::<return>.run"], [4, "function:main.ts#factory"],
    [6, "function:main.ts#choose"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[6, "dynamic"]]);
});
