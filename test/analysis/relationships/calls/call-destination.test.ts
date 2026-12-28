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

test("attributes regular expressions, fluent calls and verified library instances without trusting passthrough types", () => {
  using dir = createTempDirectory("receivers");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "node_modules/catalog/index.d.ts": [
      "export class Client { load(): string; next(): this }",
      "export function make(): Client;",
      "export function identity<T>(value: T): T;",
      "export function forward(input: Client): Client;",
    ].join("\n"),
    "node_modules/@types/node/index.d.ts": [
      'declare module "node:fs" { export class Stats { isFile(): boolean } export function statSync(path: string): Stats }',
    ].join("\n"),
    "main.ts": [
      'import { Client, identity, make, forward } from "catalog";',
      'import { statSync, type Stats } from "node:fs";',
      "function test(input: number[], injected: Client, fake: Stats, get: typeof make) {",
      "  /x/.test('x');",
      "  'x,y'.split(',').sort().map(String);",
      "  new Client().load();",
      "  const api = make(); api.next().load();",
      "  statSync('p').isFile();",
      "  input.map(String);",
      "  injected.load();",
      "  fake.isFile();",
      "  get().load();",
      "  identity(injected).load();",
      "  new Map<string, number[]>().get('x')?.map(String);",
      '  const spoof = { map() {} } as unknown as Pick<number[], "map">;',
      "  spoof.map(String);",
      "  const alias = /a/; alias.exec('abc');",
      "  forward(injected).load();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  const sites = result.unresolvedCalls!;
  expect(sites.map(s => [s.line, s.destination])).toEqual([
    ...[4, 5, 5, 5].map(line => [line, "standard-library"]),
    ...[6, 6, 7, 7, 7].map(line => [line, "external-dependency"]),
    [8, "node-builtin"], [8, "node-builtin"],
    ...[9, 10, 11, 12, 12, 13].map(line => [line, "dynamic"]),
    [13, "external-dependency"], [14, "dynamic"], [14, "standard-library"], [14, "standard-library"],
    [16, "dynamic"], [17, "standard-library"], [18, "dynamic"], [18, "external-dependency"],
  ]);
  expect(sites.filter(s => s.destination === "dynamic").map(s => s.evidence?.signature?.origin)).toEqual([
    "standard-library", "external-dependency", "node-builtin", "external-dependency", "external-dependency",
    "external-dependency", "standard-library", "standard-library", "external-dependency",
  ]);
  expect(sites.find(s => s.line === 10)?.evidence?.signature).toEqual({
    origin: "external-dependency", kind: "MethodDeclaration", file: "index.d.ts", package: "catalog",
    name: "load", line: 1, column: 23,
  });
  expect(sites.find(s => s.line === 8)?.evidence).toEqual({ basis: "receiver", module: "node:fs" });
  expect(sites.find(s => s.line === 11)?.evidence?.signature?.module).toBe("node:fs");
});

test("requires agreement across all receiver sources and recognises the compiler's global namespace", () => {
  using dir = createTempDirectory("receiver-sources");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "function closed(items: number[]) { items.map(String); }",
      "function mixed(items: number[]) { items.map(String); }",
      "function create(flag: boolean) { if (flag) return [1]; return [2]; }",
      "export function use(flag: boolean, supplied: number[], scope: typeof globalThis) {",
      "  closed([1]); closed([2]);",
      "  mixed([1]); mixed(supplied);",
      "  (flag ? [1] : [2]).map(String);",
      "  (flag ? [1] : supplied).map(String);",
      "  (flag ? [1] : ['a']).map(String);",
      "  create(flag).map(String);",
      "  globalThis.parseInt('1');",
      "  scope.parseInt('1');",
      "  const root = globalThis; root.parseInt('1');",
      "  const shadow = { parseInt() { return 1; } }; shadow.parseInt();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.at(-1)?.calleeId).toBe("method:main.ts#use::shadow.parseInt");
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [1, "standard-library"], [2, "dynamic"], [7, "standard-library"], [8, "dynamic"],
    [9, "standard-library"], [10, "standard-library"], [11, "standard-library"], [12, "dynamic"], [13, "standard-library"],
  ]);
});

test("follows a library's concrete readonly field and rejects replaceable, generic and forwarded fields", () => {
  using dir = createTempDirectory("readonly-field");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "node_modules/catalog/index.d.ts": [
      "export class Client { load(): number }",
      "export class Context { readonly client: Client; replaceable: Client; constructor(client?: Client) }",
      "export class Wrapper<T> { readonly value: T; constructor(value: T) }",
      "export function create(): Context & { id: string };",
    ].join("\n"),
    "main.ts": [
      'import { type Client, Context, Wrapper, create } from "catalog";',
      "export function use(input: Client, context: Context) {",
      "  const project = create();",
      "  project.client.load();",
      "  const { client: service } = project; service.load();",
      "  project.replaceable.load();",
      "  context.client.load();",
      "  new Context(input).client.load();",
      "  new Wrapper(input).value.load();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    ...[3, 4, 5].map(line => [line, "external-dependency"]), [6, "dynamic"], [7, "dynamic"],
    [8, "dynamic"], [8, "external-dependency"], [9, "dynamic"], [9, "external-dependency"],
  ]);
});

test("requires a real factory for callable library results and export identity for Node globals", () => {
  using dir = createTempDirectory("factory-exports");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "node_modules/catalog/index.d.ts": [
      "export interface Query { (text: string): void }",
      "export function prepare(): Query;",
      "export function forward(input: Query): Query;",
    ].join("\n"),
    "node_modules/@types/node/index.d.ts": [
      'declare module "node:module" { interface Load { (path: string): unknown } export function createRequire(path: string): Load }',
      'declare module "node:buffer" {',
      '  global { interface Bytes { size(): number } var Buffer: Bytes; var other: Bytes; }',
      '  export { Buffer };',
      '}',
    ].join("\n"),
    "main.ts": [
      'import { prepare, forward, type Query } from "catalog";',
      'import { createRequire } from "node:module";',
      "export function use(factory: typeof prepare, input: Query) {",
      '  prepare()("text");',
      '  const load = createRequire("app"); load("dep");',
      '  factory()("text");',
      '  forward(input)("text");',
      "  Buffer.size();",
      "  other.size();",
      "  { const Buffer = { size() { return 1; } }; Buffer.size(); }",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => s.calleeId)).toEqual(["method:main.ts#use::Buffer.size"]);
  const sites = result.unresolvedCalls!;
  expect(sites.map(s => [s.line, s.destination])).toEqual([
    [4, "external-dependency"], [4, "external-dependency"], [5, "node-builtin"], [5, "node-builtin"],
    [6, "dynamic"], [6, "dynamic"], [7, "dynamic"], [7, "external-dependency"], [8, "node-builtin"], [9, "dynamic"],
  ]);
  expect(sites[0].evidence).toEqual({ basis: "factory-result", package: "catalog", module: "catalog" });
  expect(sites[3].evidence).toEqual({ basis: "factory-result", module: "node:module" });
  expect(sites[8].evidence).toEqual({ basis: "value-binding", module: "node:buffer" });
});

test("tracks writes through aliases without treating unrelated instances as modified", () => {
  using dir = createTempDirectory("written-receiver");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "function a() {} function b() {}",
      "export function use() {",
      "  const changed = [1], untouched = [2], copy = changed;",
      "  copy.join = () => 'local';",
      "  changed.join();",
      "  untouched.join();",
      "  const pair = [a, b] as const, alias = pair;",
      "  (alias as unknown as (typeof a)[])[0] = b;",
      "  pair[0]();",
      "  pair[1]();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([[10, "function:main.ts#b"]]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [5, "dynamic"], [6, "standard-library"], [9, "dynamic"],
  ]);
});

test("keeps an escaped array or instance dynamic even if its original method has a library signature", () => {
  using dir = createTempDirectory("escaped-receivers");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "export function use() {",
      "  const list = [1], alias = list, other = [2];",
      "  const set = new Set<number>(), intact = new Set<number>();",
      "  Object.assign(alias, { join() { return 'custom'; } });",
      "  Object.assign(set, { has() { return false; } });",
      "  list.join(); other.join();",
      "  set.has(0); intact.has(0);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const sites = result.unresolvedCalls!.filter(s => s.line > 5);
  expect(sites.map(s => [s.line, s.destination, s.evidence?.signature?.name])).toEqual([
    [6, "dynamic", "join"], [6, "standard-library", undefined],
    [7, "dynamic", "has"], [7, "standard-library", undefined],
  ]);
});

test("distinguishes reads before an escape from deferred or repeated reads", () => {
  using dir = createTempDirectory("effect-order");
  const project = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "function immediately(cb: () => void) { cb(); }",
      "export function use(save: (cb: () => void) => void, change: (list: number[]) => void, count: number) {",
      "  const list = [1];",
      "  list.join();",
      "  immediately(() => list.join());",
      "  save(() => list.join());",
      "  const later = () => list.join();",
      "  change(list);",
      "  list.join(); later();",
      "  const shared = [2];",
      "  while (count--) { shared.join(); change(shared); }",
      "  const map = new Map<number, number>();",
      "  Array.from(map); map.get(1);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const methods = result.unresolvedCalls!.filter(site => [4, 5, 6, 7, 9, 11, 13].includes(site.line)
    && (site.destination === "standard-library" || site.evidence?.signature?.name === "join"));
  expect(methods.map(site => [site.line, site.destination])).toEqual([
    [4, "standard-library"], [5, "standard-library"], [6, "dynamic"], [7, "dynamic"], [9, "dynamic"],
    [11, "dynamic"], [13, "standard-library"], [13, "standard-library"],
  ]);
});

test("recognises branded primitives without accepting structural or asserted substitutes", () => {
  using dir = createTempDirectory("primitive-intersection");
  const project = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "type Brand = { readonly kind: unique symbol };",
      "type Path = string & Brand;",
      'type Text = Pick<string, "slice"> & Brand;',
      "export function use(path: Path, price: number & Brand, injected: Text, either: Path | Text) {",
      "  path.slice(1);",
      "  price.toFixed(2);",
      "  injected.slice(1);",
      "  either.slice(1);",
      "  (injected as Path).slice(1);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [5, "standard-library"], [6, "standard-library"], [7, "dynamic"], [8, "dynamic"], [9, "dynamic"],
  ]);
});

test("recognises fresh rest arrays while rejecting reassignment and member writes", () => {
  using dir = createTempDirectory("rest-receivers");
  const project = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "export function use(input: number[], ...values: number[]) {",
      "  const [first, ...others] = input;",
      "  const copy = values;",
      "  copy.map(String);",
      "  others.every(Boolean);",
      "  input.map(String);",
      "  const { ...object } = { map: input.map };",
      "  object.map(String);",
      "}",
      "export function replaced(input: number[], ...rest: number[]) { rest = input; rest.map(String); }",
      "export function written(...rest: number[]) { const copy = rest; copy.join = () => ''; rest.join(); }",
      "export function assigned(input: number[]) { let [...a] = input; a = input; a.map(String); }",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [4, "standard-library"], [5, "standard-library"],
    ...[6, 8, 10, 11, 12].map(line => [line, "dynamic"]),
  ]);
});

test("requires a verified array producer and concrete library element for iteration", () => {
  using dir = createTempDirectory("iteration-receivers");
  const project = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "node_modules/catalog/index.d.ts": [
      "export class Item { run(): void }",
      "export function items(): Item[];",
      "export function wrap<T>(input: T): T[];",
      "export function forward(input: Item): Item[];",
      "export function echo(input: Item[]): Item[];",
    ].join("\n"),
    "node_modules/@types/node/index.d.ts":
      'declare module "node:fs" { export class Entry { isFile(): boolean } export function read(): Entry[] }',
    "main.ts": [
      'import { items, wrap, forward, echo, type Item } from "catalog";',
      'import { read } from "node:fs";',
      "export function use(input: Item[], supplied: typeof items, other: Item) {",
      "  for (const entry of read()) entry.isFile();",
      "  for (const item of items()) item.run();",
      "  for (const item of supplied()) item.run();",
      "  for (const item of wrap(other)) item.run();",
      "  for (const item of forward(other)) item.run();",
      "  for (const item of echo(input)) item.run();",
      "  for (const item of input) item.run();",
      "  for (let item of items()) { item = other; item.run(); }",
      "  const list = items(); list[0] = other;",
      "  for (const item of list) item.run();",
      "  for (const item of items()) { item.run = () => {}; item.run(); }",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  const members = result.unresolvedCalls!.filter(s => s.evidence?.basis !== "module-export");
  expect(members.map(s => [s.line, s.destination])).toEqual([
    [4, "node-builtin"], [5, "external-dependency"], ...[6, 6, 7, 8, 9, 10, 11, 13, 14].map(line => [line, "dynamic"]),
  ]);
  expect(members[0].evidence).toEqual({ basis: "receiver", module: "node:fs" });
  expect(members[1].evidence).toEqual({ basis: "receiver", package: "catalog", module: "catalog" });
});

test("follows a direct collection wrapper and rejects nonempty fallbacks, storage and escapes", () => {
  using dir = createTempDirectory("iteration-sources");
  const project = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "node_modules/catalog/index.d.ts": [
      "export class Item { run(): void }",
      "export function items(): Item[];",
      "export function check(input: Item[]): void;",
    ].join("\n"),
    "main.ts": [
      'import { items, check, type Item } from "catalog";',
      "function attempt<T>(read: () => T): T | undefined { try { return read(); } catch { return undefined; } }",
      "function mutated(input: Item) { const result = items(); result[0] = input; return result; }",
      "export function use(input: Item) {",
      "  for (const x of attempt(() => items()) ?? []) x.run();",
      "  const list = attempt(() => items());",
      "  if (!list) return;",
      "  for (const x of list) x.run();",
      "  for (const x of attempt(() => items()) ?? [input]) x.run();",
      "  const escaped = items(); check(escaped);",
      "  for (const x of escaped) x.run();",
      "  for (const x of mutated(input)) x.run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.unresolvedCalls?.filter(s => s.evidence?.basis === "receiver" || s.evidence?.signature?.name === "run")
    .map(s => [s.line, s.destination])).toEqual([
    [5, "external-dependency"], [8, "external-dependency"], [9, "dynamic"], [11, "dynamic"], [12, "dynamic"],
  ]);
});

test("keeps conflicting global declarations separate from shadowed and injected functions", () => {
  using dir = createTempDirectory("merged-globals");
  const project = writeTypeScriptProject(dir.path, config, {
    "node_modules/@types/node/index.d.ts": "declare function parseInt(input: number): number;",
    "main.ts": [
      "parseInt(1);",
      "export function alias() { const parse = parseInt; parse('1'); }",
      "globalThis.parseInt(1);",
      "export function use(parseInt: (n: number) => number) { parseInt(1); }",
      "{ const parseInt = () => 1; parseInt(); }",
      "parseFloat('1');",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([[5, "variable:main.ts#<file>::parseInt"]]);
  const sites = result.unresolvedCalls!;
  expect(sites.map(s => [s.line, s.destination, s.evidence?.basis])).toEqual([
    [1, "dynamic", "ambiguous-binding"], [2, "dynamic", "ambiguous-binding"], [3, "dynamic", "ambiguous-binding"],
    [4, "dynamic", "parameter"], [6, "standard-library", "value-binding"],
  ]);
  for (const { evidence } of sites.slice(0, 3)) {
    expect(evidence?.signature).toBeUndefined();
    expect(evidence?.signatureCandidates).toEqual([
      expect.objectContaining({ name: "parseInt", origin: "standard-library", file: "lib.es5.d.ts" }),
      { name: "parseInt", origin: "external-dependency", file: "index.d.ts", kind: "FunctionDeclaration",
        package: "@types/node", line: 1, column: 1 },
    ]);
  }
  expect(sites[3].evidence?.signature?.origin).toBe("project-local");
});

test("retains competing contracts instead of selecting the first union member", () => {
  using dir = createTempDirectory("contract-candidates");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "class A { run() {} }",
      "class B { run() {} }",
      "function left() {}",
      "function right() {}",
      "export function test(service: A | B, flag: boolean, missing: any) {",
      "  service.run();",
      "  const branch = flag ? left : right; branch();",
      "  missing();",
      "}",
      "function choose(b: boolean) { if (b) return left; return right; }",
      "function invoke(cb: () => void) { cb(); }",
      "export function use(flag: boolean) { choose(flag)(); invoke(left); invoke(right); }",
    ].join("\n"),
  });
  const report = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(report.calls.map(s => s.calleeId)).toEqual([
    "function:main.ts#choose", "function:main.ts#invoke", "function:main.ts#invoke",
  ]);
  expect(report.diagnostics).toBeUndefined();
  const sites = report.unresolvedCalls!;
  expect(sites.map(s => s.evidence?.signature)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect(sites.map(s => s.evidence?.signatureCandidates?.map(c => [c.origin, c.name, c.line]))).toEqual([
    [["project-local", "run", 1], ["project-local", "run", 2]],
    [["project-local", "left", 3], ["project-local", "right", 4]],
    undefined,
    [["project-local", "left", 3], ["project-local", "right", 4]],
    [["project-local", "left", 3], ["project-local", "right", 4]],
  ]);
});

test("keeps the narrowed callback contract separate from non-callable sentinels and unknown inputs", () => {
  using dir = createTempDirectory("guarded-callback");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies, "main.ts": [
      "const skip = Symbol();",
      "type Host = { read: (() => string) | typeof skip };",
      "export function use(host: Host | undefined, input: any, flag: boolean) {",
      "  const read = host?.read ?? skip;",
      "  if (typeof read === 'function') read();",
      "  const unknown = flag ? input : read;",
      "  unknown();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination, s.evidence?.signature])).toEqual([
    [1, "standard-library", undefined],
    [5, "dynamic", { origin: "project-local", file: "main.ts", kind: "FunctionType", line: 2, column: 22 }],
    [7, "dynamic", undefined],
  ]);
});

test("type-only and asserted namespace aliases cannot establish a runtime target", () => {
  using dir = createTempDirectory("type-only");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "lib.ts": "export function run() {} export function make() { return run; }",
    "other.ts": "export function run() {}",
    "barrel.ts": 'export type { run } from "./lib"; export * as tools from "./lib";',
    "main.ts": [
      'import type { run } from "./lib";',
      'import { run as through } from "./barrel";',
      'import type * as lib from "./lib";',
      'import * as other from "./other";',
      'import type { lookup } from "catalog";',
      "run();",
      "through();",
      "lib.run();",
      "lookup();",
      '(other as typeof import("./lib")).run();',
      "other.run();",
      "const copy = lib; copy.run();",
      'import type * as barrel from "./barrel";',
      "barrel.tools.run();",
      "copy.make()();",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([[11, "function:other.ts#run"]]);
  expect(result.unresolvedCalls?.map(s => s.line)).toEqual([6, 7, 8, 9, 10, 12, 14, 15, 15]);
  expect(result.unresolvedCalls?.every(s => s.destination === "unknown" || s.destination === "dynamic")).toBe(true);
});

test("checks runtime namespace exports across type-only barrels, destructuring and awaited imports", () => {
  using dir = createTempDirectory("type-only-barrels");
  const path = writeTypeScriptProject(dir.path, config, {
    ...dependencies,
    "lib.ts": "export function read() {} export function write() {}",
    "barrel.ts": 'export type { read } from "./lib"; export { write } from "./lib";',
    "hidden.ts": 'export type * from "./lib";',
    "main.ts": [
      'import * as api from "./barrel";',
      'import * as hidden from "./hidden";',
      "async function use() {",
      "  api.read();",
      "  const key = 'read'; api[key]();",
      "  const { read: readOnly } = api; readOnly();",
      "  hidden.write();",
      '  (await import("./hidden")).read();',
      "  api.write();",
      "  const { write: actual } = api; actual();",
      '  (await import("./barrel")).write();',
      '  (hidden as unknown as typeof import("./lib")).write();',
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([9, 10, 11].map(n => [n, "function:lib.ts#write"]));
  expect(result.unresolvedCalls?.map(s => s.line)).toEqual([4, 5, 6, 7, 8, 12]);
  expect(result.unresolvedCalls?.every(s => s.destination === "unknown" || s.destination === "dynamic")).toBe(true);
});

test("keeps the supplying module on awaited and import-equals calls without trusting injected namespaces", () => {
  using dir = createTempDirectory("module-suppliers");
  const path = writeTypeScriptProject(dir.path, { compilerOptions: { ...config.compilerOptions, module: "NodeNext", moduleResolution: "NodeNext" } }, {
    ...dependencies, "main.cts": [
      'import legacy = require("catalog");',
      'import path = require("node:path");',
      'async function use(injected: typeof import("catalog")) {',
      '  const api = await import("catalog");',
      '  api.lookup();',
      '  (await import(("catalog"))).lookup();',
      '  (await import("node:path")).join("a");',
      '  legacy.lookup();',
      '  path.join("b");',
      '  injected.lookup();',
      '}',
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination, s.evidence?.module, s.evidence?.package])).toEqual([
    [5, "external-dependency", "catalog", "catalog"], [6, "external-dependency", "catalog", "catalog"],
    [7, "node-builtin", "node:path", undefined],
    [8, "external-dependency", "catalog", "catalog"], [9, "node-builtin", "node:path", undefined],
    [10, "dynamic", undefined, undefined],
  ]);
});
