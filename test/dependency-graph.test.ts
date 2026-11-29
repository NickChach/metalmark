import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileSystemWithLib } from "typescript/fs";
import { expect, test } from "vitest";
import { buildDependencyGraph, type DependencyEdge, type DependencyRelationship } from "../src/dependency-graph.ts";
import { findDependents } from "../src/dependency-traversal.ts";
import { buildTypeScriptGraph, collectTypeScriptGraph } from "../src/typescript-graph.ts";
import { withTypeScriptProject } from "../src/typescript-project.ts";
import { writeFixtureFiles } from "./fixtures/write-fixture-files.ts";

test("builds a detached graph from an in-memory configured project", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-memory-graph-"));
  const configPath = join(fixture.path, "tsconfig.json");
  const sourcePath = join(fixture.path, "entry.ts");

  const fileSystem = createFileSystemWithLib([
    [configPath, JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: ["entry.ts"],
    })],
    [join(fixture.path, "quote.ts"), "export interface Quote { cents: number }"],
    [sourcePath, [
      'import type { Quote } from "./quote";',
      "function price(): Quote { return { cents: 5 }; }",
      "function checkout() { return price(); }",
    ].join("\n")],
  ]);
  const graph = withTypeScriptProject(configPath, collectTypeScriptGraph, fileSystem);

  expect(graph.configPath).toBe(configPath);
  const quote = "interface:quote.ts#Quote";
  expect(graph.nodes.map(({ id }) => id)).toEqual([
    "file:entry.ts",
    "file:quote.ts",
    "function:entry.ts#checkout",
    "function:entry.ts#price",
    quote,
    "property:quote.ts#Quote%23cents",
  ]);
  expect(findDependents(graph, [quote]).dependents.map(({ id, path }) => ({
    id,
    kinds: path.map(({ kind }) => kind),
  }))).toEqual([
    { id: "function:entry.ts#checkout", kinds: ["TYPE_DEPENDS_ON"] },
    { id: "function:entry.ts#price", kinds: ["TYPE_DEPENDS_ON"] },
  ]);
});

test("builds one typed edge per dependency and preserves call sites, recursion and isolated symbols", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-graph-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }));
  writeFileSync(join(fixture.path, "pricing.ts"), "export function calculatePrice() {}");
  writeFileSync(join(fixture.path, "checkout.ts"), [
    'import { calculatePrice as price } from "./pricing";',
    "function receipt() {}",
    "function checkout(again: boolean) {",
    "  price(); price();",
    "  if (again) checkout(false);",
    "}",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const checkout = "function:checkout.ts#checkout";
  const receipt = "function:checkout.ts#receipt";
  const price = "function:pricing.ts#calculatePrice";
  const recursiveCall: DependencyEdge = {
    from: checkout,
    kind: "CALLS",
    to: checkout,
    evidence: [{ file: "checkout.ts", line: 5, column: 14 }],
  };
  const priceCalls: DependencyEdge = {
    from: checkout,
    kind: "CALLS",
    to: price,
    evidence: [
      { file: "checkout.ts", line: 4, column: 3 },
      { file: "checkout.ts", line: 4, column: 12 },
    ],
  };
  expect(graph.configPath).toBe(configPath);
  expect(graph.nodes.map(({ id }) => id)).toEqual(["file:checkout.ts", "file:pricing.ts", checkout, receipt, price]);
  expect(graph.edges.filter(({ kind }) => kind === "CALLS")).toEqual([recursiveCall, priceCalls]);
  expect(graph.outgoing.get(checkout)).toEqual([recursiveCall, priceCalls]);
  expect(graph.incoming.get(checkout)).toEqual([recursiveCall]);
  expect(graph.incoming.get(price)).toEqual([priceCalls]);
  expect(graph.outgoing.get(receipt)).toEqual([]);
  expect(graph.incoming.get(receipt)).toEqual([]);
});

test("records function references in const and mutable initializers", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-alias-graph-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: ["checkout.ts"],
    }),
    "pricing.ts": "export function calculatePrice() {}",
    "checkout.ts": [
      'import * as pricing from "./pricing";',
      'const price = pricing["calculatePrice"];',
      "let current = pricing.calculatePrice;",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  expect(graph.edges.filter(({ kind }) => kind === "REFERENCES")).toEqual([{
    from: "variable:checkout.ts#current",
    kind: "REFERENCES",
    to: "function:pricing.ts#calculatePrice",
    evidence: [{ file: "checkout.ts", line: 3, column: 15 }],
  }, {
    from: "variable:checkout.ts#price",
    kind: "REFERENCES",
    to: "function:pricing.ts#calculatePrice",
    evidence: [{ file: "checkout.ts", line: 2, column: 15 }],
  }]);
});

test("resolves explicit type references and follows them alongside calls", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-type-dependencies-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }));
  writeFileSync(join(fixture.path, "pricing.ts"), [
    "export interface Rate { cents: number }",
    "export interface Rate { currency?: string }",
    "export class Schedule {}",
    "export default class {}",
  ].join("\n"));
  writeFileSync(join(fixture.path, "barrel.ts"), 'export type { Rate as Price, Schedule } from "./pricing";');
  writeFileSync(join(fixture.path, "checkout.ts"), [
    'import type { Price as Rate, Schedule as LocalSchedule } from "./barrel";',
    'import type * as rates from "./barrel";',
    "type Summary = { primary: Rate; secondary: rates.Price };",
    'type Inline = import("./barrel").Price;',
    "function quote(): Summary {",
    "  const format = (rate: Rate): Summary => ({ primary: rate, secondary: rate });",
    "  return format({ cents: 1 });",
    "}",
    "function checkout() { return quote(); }",
    "function shadow<Rate>(rate: Rate) { return rate; }",
    'function local() { type Rate = string; const text: Rate = ""; return text; }',
    "type Ignored = Array<Missing>;",
    "type Pair = { first: string; second: string };",
    'const { first, second }: Pair = { first: "", second: "" }, extra = 1;',
    "class Receipt { detail!: Summary; }",
    "interface Container { amount: Rate }",
    "type ScheduleInput = LocalSchedule | rates.Schedule;",
    'type Anonymous = import("./pricing").default;',
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const { edges } = graph;
  const rate = "interface:pricing.ts#Rate";
  const checkout = "function:checkout.ts#checkout";
  const quote = "function:checkout.ts#quote";
  const summary = "type-alias:checkout.ts#Summary";
  const pair = "type-alias:checkout.ts#Pair";
  const typeEdge = (from: string, to: string, ...locations: [number, number][]): DependencyEdge => ({
    from,
    to,
    kind: "TYPE_DEPENDS_ON",
    evidence: locations.map(([line, column]) => ({ file: "checkout.ts", line, column })),
  });
  const checkoutCall: DependencyEdge = {
    from: checkout,
    to: quote,
    kind: "CALLS",
    evidence: [{ file: "checkout.ts", line: 9, column: 30 }],
  };
  const quoteUsesRate = typeEdge(quote, rate, [6, 25]);
  expect(edges.filter(({ kind }) => kind !== "IMPORTS")).toEqual([
    typeEdge("class:checkout.ts#Receipt", summary, [15, 26]),
    checkoutCall,
    typeEdge(checkout, summary, [9, 10]),
    quoteUsesRate,
    typeEdge(quote, summary, [5, 19], [6, 32]),
    typeEdge("interface:checkout.ts#Container", rate, [16, 31]),
    typeEdge("type-alias:checkout.ts#Inline", rate, [4, 34]),
    typeEdge("type-alias:checkout.ts#ScheduleInput", "class:pricing.ts#Schedule", [17, 22], [17, 44]),
    typeEdge(summary, rate, [3, 27], [3, 50]),
    {
      from: "variable:checkout.ts#first",
      kind: "READS",
      to: "property:checkout.ts#Pair%23first",
      evidence: [{ file: "checkout.ts", line: 14, column: 9 }],
    },
    typeEdge("variable:checkout.ts#first", pair, [14, 26]),
    {
      from: "variable:checkout.ts#second",
      kind: "READS",
      to: "property:checkout.ts#Pair%23second",
      evidence: [{ file: "checkout.ts", line: 14, column: 16 }],
    },
    typeEdge("variable:checkout.ts#second", pair, [14, 26]),
  ]);
  expect(findDependents(graph, [rate]).dependents.find(({ id }) => id === checkout)).toEqual({
    id: checkout,
    distance: 2,
    targetId: rate,
    path: [checkoutCall, quoteUsesRate],
  });
});

test("finds local type dependencies through inferred return types", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-inferred-types-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true }, files: ["checkout.ts"] }),
    "model.ts": [
      "export interface Quote { amount: number }",
      "export interface Rejection { reason: string }",
      "export type Batch<T> = { entries: T[] };",
      "export declare const quote: Quote;",
      "export declare const rejection: Rejection;",
      "export declare const batch: Batch<Quote>;",
      "export declare const detailed: Quote & Rejection;",
    ].join("\n"),
    "checkout.ts": [
      'import { quote, rejection, batch, detailed } from "./model";',
      "export function getQuote() { return quote; }",
      "export function getBatch() { return batch; }",
      "export async function getLatest(ok: boolean) { return ok ? quote : rejection; }",
      "export const list = (() => [quote, quote]);",
      "export const wrap = function () { return { nested: { quote } }; };",
      "export class Reader {",
      "  getQuote() { return quote; }",
      "}",
      "export function count() { return 0; }",
      "export function details() { return detailed; }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  const quote = "interface:model.ts#Quote";
  const rejection = "interface:model.ts#Rejection";
  const getQuote = "function:checkout.ts#getQuote";
  const typeEdges = graph.edges.filter(({ kind, from }) => kind === "TYPE_DEPENDS_ON" && from.includes(":checkout.ts#"));
  expect(typeEdges.map(({ from, to }) => [from, to])).toEqual([
    ["function:checkout.ts#details", quote],
    ["function:checkout.ts#details", rejection],
    ["function:checkout.ts#getBatch", quote],
    ["function:checkout.ts#getBatch", "type-alias:model.ts#Batch"],
    ["function:checkout.ts#getLatest", quote],
    ["function:checkout.ts#getLatest", rejection],
    [getQuote, quote],
    ["method:checkout.ts#Reader%23getQuote", quote],
    ["variable:checkout.ts#list", quote],
    ["variable:checkout.ts#wrap", quote],
  ]);
  expect(findDependents(graph, [quote], 1).dependents.find(({ id }) => id === getQuote)).toEqual({
    id: getQuote,
    distance: 1,
    targetId: quote,
    path: [{
      from: getQuote,
      to: quote,
      kind: "TYPE_DEPENDS_ON",
      evidence: [{ file: "checkout.ts", line: 2, column: 17 }],
    }],
  });
});

test("traces enum members, named bases, and implemented types through aliases", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-type-relationships-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["use.ts"],
  }));
  writeFileSync(join(fixture.path, "model.ts"), [
    'export enum Mode { Quick, "safe-mode", ["Named"] }',
    "export class Base<T> {}",
    "export interface Contract<T> {}",
    "export interface Extra {}",
    "export type Alias = { id: number };",
  ].join("\n"));
  const source = [
    'import { Base as Parent, Mode as Setting } from "./model";',
    'import * as m from "./model";',
    "interface Derived extends m.Contract<Setting.Quick>, m.Extra {}",
    "class Runner extends Parent<Setting> implements Derived, m.Alias { id = 1; }",
    "class Job extends m.Base<Setting.Quick> { parent!: Parent<string>; }",
    "type ModeOnly = Setting;",
    "type Exact = m.Mode.Quick;",
    'type InlineMode = import("./model").Mode.Quick;',
    "type Computed = m.Mode.Named;",
    'class Wrapped extends (m["Base"])<Setting> {}',
  ];
  writeFileSync(join(fixture.path, "use.ts"), source.join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const { nodes, edges } = graph;
  const mode = "enum:model.ts#Mode";
  const quick = "enum-member:model.ts#Mode.Quick";
  expect(nodes.filter(({ kind }) => kind === "enum" || kind === "enum-member")).toMatchObject([
    { id: "enum-member:model.ts#Mode.Named", kind: "enum-member", name: "Mode.Named", line: 1, column: 40 },
    { id: quick, kind: "enum-member", name: "Mode.Quick", line: 1, column: 20 },
    { id: "enum-member:model.ts#Mode.safe-mode", kind: "enum-member", name: "Mode.safe-mode", line: 1, column: 27 },
    { id: mode, kind: "enum", name: "Mode", line: 1, column: 13 },
  ]);

  const base = "class:model.ts#Base";
  const derived = "interface:use.ts#Derived";
  const contract = "interface:model.ts#Contract";
  const runner = "class:use.ts#Runner";
  const job = "class:use.ts#Job";
  const edge = (from: string, kind: DependencyEdge["kind"], to: string, line: number, name: string): DependencyEdge => ({
    from,
    kind,
    to,
    evidence: [{ file: "use.ts", line, column: source[line - 1].lastIndexOf(name) + 1 }],
  });
  const implementsDerived = edge(runner, "IMPLEMENTS", derived, 4, "Derived");
  const extendsContract = edge(derived, "EXTENDS", contract, 3, "Contract");
  expect(edges.filter(({ kind }) => kind !== "IMPORTS")).toEqual([
    edge(job, "EXTENDS", base, 5, "Base"),
    edge(job, "TYPE_DEPENDS_ON", base, 5, "Parent"),
    edge(job, "TYPE_DEPENDS_ON", quick, 5, "Quick"),
    edge(job, "TYPE_DEPENDS_ON", mode, 5, "Quick"),
    edge(runner, "EXTENDS", base, 4, "Parent"),
    implementsDerived,
    edge(runner, "IMPLEMENTS", "type-alias:model.ts#Alias", 4, "Alias"),
    edge(runner, "TYPE_DEPENDS_ON", mode, 4, "Setting"),
    edge("class:use.ts#Wrapped", "EXTENDS", base, 10, '"Base"'),
    edge("class:use.ts#Wrapped", "TYPE_DEPENDS_ON", mode, 10, "Setting"),
    extendsContract,
    edge(derived, "EXTENDS", "interface:model.ts#Extra", 3, "Extra"),
    edge(derived, "TYPE_DEPENDS_ON", quick, 3, "Quick"),
    edge(derived, "TYPE_DEPENDS_ON", mode, 3, "Quick"),
    edge("type-alias:use.ts#Computed", "TYPE_DEPENDS_ON", "enum-member:model.ts#Mode.Named", 9, "Named"),
    edge("type-alias:use.ts#Computed", "TYPE_DEPENDS_ON", mode, 9, "Named"),
    edge("type-alias:use.ts#Exact", "TYPE_DEPENDS_ON", quick, 7, "Quick"),
    edge("type-alias:use.ts#Exact", "TYPE_DEPENDS_ON", mode, 7, "Quick"),
    edge("type-alias:use.ts#InlineMode", "TYPE_DEPENDS_ON", quick, 8, "Quick"),
    edge("type-alias:use.ts#InlineMode", "TYPE_DEPENDS_ON", mode, 8, "Quick"),
    edge("type-alias:use.ts#ModeOnly", "TYPE_DEPENDS_ON", mode, 6, "Setting"),
  ]);
  expect(findDependents(graph, [contract]).dependents.find(({ id }) => id === runner)).toEqual({
    id: runner,
    distance: 2,
    targetId: contract,
    path: [implementsDerived, extendsContract],
  });
});

test("sorts evidence on a shared edge by file, line, and column", () => {
  const nodes = [{ id: "caller" }, { id: "callee" }];
  const dependency = { from: "caller", kind: "CALLS", to: "callee" } as const;
  const { edges } = buildDependencyGraph(nodes, [
    { ...dependency, evidence: { file: "z.ts", line: 1, column: 1 } },
    { ...dependency, evidence: { file: "a.ts", line: 3, column: 1 } },
    { ...dependency, evidence: { file: "a.ts", line: 2, column: 8 } },
    { ...dependency, evidence: { file: "a.ts", line: 2, column: 4 } },
  ]);

  expect(edges).toEqual([{
    ...dependency,
    evidence: [
      { file: "a.ts", line: 2, column: 4 },
      { file: "a.ts", line: 2, column: 8 },
      { file: "a.ts", line: 3, column: 1 },
      { file: "z.ts", line: 1, column: 1 },
    ],
  }]);
});

test.each(["from", "to"])("rejects a relationship with an unknown %s node", endpoint => {
  const symbols = [{ id: "caller" }, { id: "callee" }];
  const relationship: DependencyRelationship = {
    from: "caller",
    kind: "CALLS",
    to: "callee",
    evidence: { file: "app.ts", line: 2, column: 3 },
    [endpoint]: "missing",
  };
  expect(() => buildDependencyGraph(symbols, [relationship])).toThrow("Unknown dependency graph node missing");
});

test("tracks dependencies from type queries and asserted named bases", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-type-queries-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["entry.ts"],
  }));
  writeFileSync(join(fixture.path, "model.ts"), "export class Base {} export enum Mode { Fast, Slow }");
  writeFileSync(join(fixture.path, "entry.ts"), [
    'import { Base, Mode } from "./model";',
    'import * as model from "./model";',
    "export type ModeKeys = keyof typeof Mode;",
    "export type Member = typeof model.Mode.Fast;",
    "export type Constructor = typeof Base;",
    'export type Imported = typeof import("./model").Base;',
    "export class Child extends Base! {}",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const uses = (id: string) => findDependents(graph, [id]).dependents.map(({ id, path }) => [id, path[0].kind]);
  expect(uses("class:model.ts#Base")).toEqual([
    ["class:entry.ts#Child", "EXTENDS"],
    ["type-alias:entry.ts#Constructor", "TYPE_DEPENDS_ON"],
    ["type-alias:entry.ts#Imported", "TYPE_DEPENDS_ON"],
  ]);
  expect(uses("enum:model.ts#Mode")).toEqual([
    ["type-alias:entry.ts#Member", "TYPE_DEPENDS_ON"],
    ["type-alias:entry.ts#ModeKeys", "TYPE_DEPENDS_ON"],
  ]);
  expect(uses("enum-member:model.ts#Mode.Fast")).toEqual([
    ["type-alias:entry.ts#Member", "TYPE_DEPENDS_ON"],
  ]);
});

test("preserves distinct symbol IDs for enum members and file paths with separators", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-symbol-ids-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({ files: ["schema.ts", "schema.ts#Mode.branch.ts"] }));
  writeFileSync(join(fixture.path, "schema.ts"), 'export enum Mode { "branch.ts#Status.Ready", "branch.ts%23Status.Ready" }');
  writeFileSync(join(fixture.path, "schema.ts#Mode.branch.ts"), "export enum Status { Ready }");

  const { nodes } = buildTypeScriptGraph(configPath);
  expect(nodes.filter(({ kind }) => kind === "enum-member")).toMatchObject([
    { id: "enum-member:schema.ts#Mode.branch.ts%23Status.Ready", file: "schema.ts", name: "Mode.branch.ts#Status.Ready" },
    { id: "enum-member:schema.ts#Mode.branch.ts%2523Status.Ready", file: "schema.ts", name: "Mode.branch.ts%23Status.Ready" },
    { id: "enum-member:schema.ts%23Mode.branch.ts#Status.Ready", file: "schema.ts#Mode.branch.ts", name: "Status.Ready" },
  ]);
});

test("analyzes deeply nested expressions and binding patterns", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-deep-graph-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["entry.ts"] }');
  writeFileSync(join(fixture.path, "entry.ts"), [
    "type Amount = number;",
    "function seed() { return 1; }",
    `export function total(): Amount { return seed()${" + 1".repeat(8_000)}; }`,
    `export const ${"[".repeat(8_000)}leaf${"]".repeat(8_000)} = [] as any;`,
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.nodes.map(({ id }) => id)).toContain("variable:entry.ts#leaf");
  expect(graph.edges.map(({ from, kind, to }) => [from, kind, to])).toEqual([
    ["function:entry.ts#total", "CALLS", "function:entry.ts#seed"],
    ["function:entry.ts#total", "TYPE_DEPENDS_ON", "type-alias:entry.ts#Amount"],
  ]);
});

test("traces passing, storing and returning a function through its imported name", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-function-values-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "nodenext" }, files: ["use.ts"] }),
    "model.ts": "export function handle() {}",
    "use.ts": [
      'import { handle as action } from "./model";',
      "declare function register(callback: () => void): void;",
      "register(action);",
      "export function configure() {",
      "  register(action);",
      "  let callback; callback = action;",
      "  const handlers = { action, onClick: action };",
      "  (action)();",
      "  return action;",
      "}",
      "function shadowed(action: () => void) { return action; }",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  const target = "function:model.ts#handle";
  expect(graph.incoming.get(target)?.map(({ from, kind, evidence }) => [
    from, kind, evidence.map(({ line, column }) => [line, column]),
  ])).toEqual([
    ["file:use.ts", "REFERENCES", [[3, 10]]],
    ["function:use.ts#configure", "CALLS", [[8, 3]]],
    ["function:use.ts#configure", "REFERENCES", [[5, 12], [6, 28], [7, 22], [7, 39], [9, 10]]],
  ]);
  expect(findDependents(graph, [target], undefined, { edgeKinds: new Set(["REFERENCES"]) }).dependents.map(({ id }) => id))
    .toEqual(["file:use.ts", "function:use.ts#configure"]);
});
