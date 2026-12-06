import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { DependencyEdge } from "../../../../src/graph/dependency-graph.ts";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/typescript-graph.ts";
import { writeFixtureFiles } from "../../../fixtures/write-fixture-files.ts";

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
    typeEdge("property:checkout.ts#Container%23amount", rate, [16, 31]),
    typeEdge("property:checkout.ts#Receipt%23detail", summary, [15, 26]),
    typeEdge("property:checkout.ts#Summary%23primary", rate, [3, 27]),
    typeEdge("property:checkout.ts#Summary%23secondary", rate, [3, 50]),
    typeEdge("type-alias:checkout.ts#Anonymous", "class:pricing.ts#default", [18, 38]),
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
  const impactGraph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"), {
    includeInferredTypes: false,
    includeParameterSignatures: false,
  });
  expect(impactGraph.edges).toEqual(graph.edges);
  expect(impactGraph.nodes.some(node => "inferredType" in node)).toBe(false);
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

test("tracks parameter and return types inside inferred callable properties", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-inferred-types-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true }, files: ["checkout.ts"] }),
    "model.ts": [
      "export interface Quote { amount: number }",
      "export interface Request { id: string }",
      "export declare function get(request: Request): Quote;",
      "export declare const Create: new (request: Request) => Quote;",
    ].join("\n"),
    "checkout.ts": [
      'import { get, Create } from "./model";',
      "export const defaults = { get, Create };",
      "export function wrap() { return { defaults }; }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  const edgeKinds = new Set(["TYPE_DEPENDS_ON"] as const);
  for (const target of ["interface:model.ts#Quote", "interface:model.ts#Request"]) {
    const dependents = findDependents(graph, [target], 1, { edgeKinds }).dependents;
    expect(dependents.map(({ id }) => id).filter(id => id.includes(":checkout.ts#"))).toEqual([
      "function:checkout.ts#wrap",
      "property:checkout.ts#defaults.Create",
      "property:checkout.ts#defaults.get",
      "variable:checkout.ts#defaults",
    ]);
  }
});

test("includes inferred getters in type impact for their shared property nodes", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-getter-types-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, types: [] }, files: ["reader.ts"] }),
    "reader.ts": [
      "export interface Options { item: string; }",
      'const options: Options = { item: "first" };',
      "export class Holder {",
      "  set current(_value) {}",
      "  get current() { return options; }",
      "  set broad(_value: unknown) {}",
      "  get broad() { return options; }",
      "}",
      "export const reader = { get current() { return options; } };",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"), {
    includeDiagnostics: true, includeInferredTypes: false,
  });
  expect(graph.diagnostics).toBeUndefined();
  const target = "interface:reader.ts#Options";
  const impact = findDependents(graph, [target], 1, { edgeKinds: new Set(["TYPE_DEPENDS_ON"]) });
  expect(graph.nodes.some(({ id }) => id === "property:reader.ts#Holder%23broad")).toBe(true);
  expect(impact.dependents.filter(({ id }) => id.startsWith("property:")).map(({ id, path }) => [
    id, path[0].evidence,
  ])).toEqual([
    ["property:reader.ts#Holder%23current", [{ file: "reader.ts", line: 5, column: 7 }]],
    ["property:reader.ts#reader.current", [{ file: "reader.ts", line: 9, column: 29 }]],
  ]);
});

test("follows independent instantiations of a recursive callable type", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-inferred-types-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true }, files: ["checkout.ts"] }),
    "model.ts": [
      "export interface First { id: string }",
      "export interface Second { id: number }",
      "declare function recursive<T>(value: T): typeof recursive<T[]>;",
      "export const first = recursive<First>;",
      "export const second = recursive<Second>;",
    ].join("\n"),
    "checkout.ts": [
      'import { first, second } from "./model";',
      "export const callbacks = { first, second };",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  expect(graph.edges.filter(({ from, kind }) => from.includes(":checkout.ts#") && kind === "TYPE_DEPENDS_ON")
    .map(({ from, to }) => [from, to])).toEqual([
    ["property:checkout.ts#callbacks.first", "interface:model.ts#First"],
    ["property:checkout.ts#callbacks.second", "interface:model.ts#Second"],
    ["variable:checkout.ts#callbacks", "interface:model.ts#First"],
    ["variable:checkout.ts#callbacks", "interface:model.ts#Second"],
  ]);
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
    {
      from: "enum-member:model.ts#Mode.Named", kind: "READS", to: "enum-member:model.ts#Mode.safe-mode",
      evidence: [{ file: "model.ts", line: 1, column: 40 }],
    },
    {
      from: "enum-member:model.ts#Mode.safe-mode", kind: "READS", to: quick,
      evidence: [{ file: "model.ts", line: 1, column: 27 }],
    },
    extendsContract,
    edge(derived, "EXTENDS", "interface:model.ts#Extra", 3, "Extra"),
    edge(derived, "TYPE_DEPENDS_ON", quick, 3, "Quick"),
    edge(derived, "TYPE_DEPENDS_ON", mode, 3, "Quick"),
    edge("property:use.ts#Job%23parent", "TYPE_DEPENDS_ON", base, 5, "Parent"),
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
    ["enum-member:model.ts#Mode.Slow", "READS"],
    ["type-alias:entry.ts#Member", "TYPE_DEPENDS_ON"],
  ]);
});
