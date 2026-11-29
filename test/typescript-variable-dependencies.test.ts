import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../src/dependency-traversal.ts";
import { resolveTypeScriptCalls } from "../src/typescript-calls.ts";
import { buildTypeScriptGraph } from "../src/typescript-graph.ts";

test("records inferred binding types and follows dependencies on named types", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-inferred-bindings-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { allowJs: true, strict: true, module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.js"],
  }));
  writeFileSync(join(fixture.path, "model.ts"), [
    "export interface Quote { cents: number }",
    "export function load(): { quote: Quote; count: number } { return { quote: { cents: 5 }, count: 1 }; }",
  ].join("\n"));
  writeFileSync(join(fixture.path, "checkout.js"), [
    'import { load } from "./model";',
    "export let amount = 5;",
    "export const fixed = 5;",
    "export const { quote, count } = load();",
    "export const snapshot = { quote };",
    "export class Order { value = quote; }",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const inferredTypes = new Map(graph.nodes.flatMap(node => "inferredType" in node ? [[node.id, node.inferredType]] : []));
  expect(inferredTypes.get("variable:checkout.js#amount")).toBe("number");
  expect(inferredTypes.get("variable:checkout.js#fixed")).toBe("5");
  expect(inferredTypes.get("variable:checkout.js#count")).toBe("number");
  expect(inferredTypes.get("variable:checkout.js#quote")).toBe('import("./model").Quote');
  expect(inferredTypes.get("property:checkout.js#snapshot.quote")).toBe('import("./model").Quote');
  expect(inferredTypes.get("property:checkout.js#Order%23value")).toBe('import("./model").Quote');

  const quote = "interface:model.ts#Quote";
  const { dependents } = findDependents(graph, [quote], 1, { edgeKinds: new Set(["TYPE_DEPENDS_ON"]) });
  expect(dependents.filter(({ id }) => id.includes(":checkout.js#")).map(({ id }) => id)).toEqual([
    "property:checkout.js#Order%23value",
    "property:checkout.js#snapshot.quote",
    "variable:checkout.js#quote",
    "variable:checkout.js#snapshot",
  ]);
});

test("traces initializer calls, imported variable reads, and type queries through impact", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-variable-graph-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }));
  writeFileSync(join(fixture.path, "settings.ts"), [
    "export function loadSettings() { return { taxRate: 0.24, limit: 10 }; }",
    "export const settings = loadSettings();",
    "export const { taxRate, limit } = settings;",
    "export const { taxRate: otherRate, limit: otherLimit } = loadSettings();",
    "export const refresh = () => loadSettings();",
  ].join("\n"));
  writeFileSync(join(fixture.path, "barrel.ts"), 'export { settings as config, taxRate, limit } from "./settings";');
  writeFileSync(join(fixture.path, "checkout.ts"), [
    'import { config as applicationSettings, taxRate } from "./barrel";',
    'import * as state from "./barrel";',
    "export function total(subtotal: number) { return subtotal * (1 + applicationSettings.taxRate); }",
    'export const threshold = state["limit"];',
    "export const snapshot = { taxRate };",
    "export type SettingsShape = typeof applicationSettings;",
    'export type Rate = typeof import("./barrel").taxRate;',
    "export type Limit = typeof state.limit;",
    "export function shadowed(taxRate: number) { return { taxRate }; }",
    "export type TaxRate = typeof applicationSettings.taxRate;",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const loader = "function:settings.ts#loadSettings";
  const settings = "variable:settings.ts#settings";
  const rate = "variable:settings.ts#taxRate";
  const limit = "variable:settings.ts#limit";
  expect(graph.incoming.get(rate)?.map(({ from, kind, evidence }) => [from, kind, evidence[0].line])).toEqual([
    ["type-alias:checkout.ts#Rate", "TYPE_DEPENDS_ON", 7],
    ["variable:checkout.ts#snapshot", "READS", 5],
  ]);
  expect(graph.incoming.get(limit)?.map(({ from, kind }) => [from, kind])).toEqual([
    ["type-alias:checkout.ts#Limit", "TYPE_DEPENDS_ON"],
    ["variable:checkout.ts#threshold", "READS"],
  ]);
  expect(graph.incoming.get(settings)?.map(({ from, kind }) => [from, kind])).toEqual([
    ["function:checkout.ts#total", "READS"],
    ["type-alias:checkout.ts#SettingsShape", "TYPE_DEPENDS_ON"],
    ["type-alias:checkout.ts#TaxRate", "TYPE_DEPENDS_ON"],
    [limit, "READS"],
    [rate, "READS"],
  ]);
  expect(findDependents(graph, [loader]).dependents.find(({ id }) => id === "function:checkout.ts#total"))
    .toMatchObject({ distance: 2, path: [{ kind: "READS", to: settings }, { kind: "CALLS", to: loader }] });
  expect(resolveTypeScriptCalls(configPath).calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    [settings, loader, 2],
    ["variable:settings.ts#otherRate", loader, 4],
    ["variable:settings.ts#otherLimit", loader, 4],
    ["variable:settings.ts#refresh", loader, 5],
  ]);
});

test("distinguishes reads, writes, and assignments to properties of a variable", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-variable-accesses-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["entry.ts"] }');
  writeFileSync(join(fixture.path, "entry.ts"), [
    "export let counter = 0, alternate = 0;",
    "const fallback = 1;",
    "export const state = { value: 0 };",
    "export function update(values: number[]) {",
    "  counter = fallback;",
    "  counter += 2;",
    "  ++counter;",
    "  [counter, alternate = fallback] = values;",
    "  ({ counter, other: alternate } = { counter: 1, other: 2 });",
    "  for (counter of values) { state.value = counter; }",
    "  return { counter };",
    "}",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const accesses = graph.outgoing.get("function:entry.ts#update")?.map(({ kind, to, evidence }) =>
    [kind, to, evidence.map(({ line }) => line)]);
  expect(accesses).toEqual([
    ["READS", "variable:entry.ts#counter", [6, 7, 10, 11]],
    ["READS", "variable:entry.ts#fallback", [5, 8]],
    ["READS", "variable:entry.ts#state", [10]],
    ["WRITES", "property:entry.ts#state.value", [10]],
    ["WRITES", "variable:entry.ts#alternate", [8, 9]],
    ["WRITES", "variable:entry.ts#counter", [5, 6, 7, 8, 9, 10]],
  ]);
});

test("traces writes and reads through different receivers to one declared property", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-property-impact-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["cart.ts"] }');
  writeFileSync(join(fixture.path, "cart.ts"), [
    "interface Cart { total: number }",
    "type Invoice = { total: number };",
    "declare const cart: Cart;",
    "function set() { cart.total = 10; }",
    'function add(other: Cart) { other["total"] += 1; }',
    "function get(other: Cart) { return other.total; }",
    "function unrelated(other: Invoice) { other.total = 0; }",
    "function ambiguous(item: Invoice | Cart) { item.total = 0; }",
    "function computed(other: Cart, key: keyof Cart) { other[key] = 0; }",
    "class Box { total = 0; static total = 0; }",
    "function clear(box: Box) { box.total = Box.total; }",
    "const slots = { 0: 1 };",
    "function first() { return slots[0]; }",
    "class Counter { #count = 0; add() { this.#count++; } }",
  ].join("\n"));
  const graph = buildTypeScriptGraph(configPath);
  const total = "property:cart.ts#Cart%23total";
  expect(graph.incoming.get(total)?.map(({ kind, from, evidence }) => [kind, from, evidence[0].line])).toEqual([
    ["READS", "function:cart.ts#add", 5],
    ["WRITES", "function:cart.ts#add", 5],
    ["READS", "function:cart.ts#get", 6],
    ["WRITES", "function:cart.ts#set", 4],
  ]);
  expect(findDependents(graph, [total], undefined, { edgeKinds: new Set(["WRITES"]) }).dependents.map(({ id }) => id))
    .toEqual(["function:cart.ts#add", "function:cart.ts#set"]);
  expect(graph.incoming.get("variable:cart.ts#cart")?.map(({ kind }) => kind)).toEqual(["READS"]);
  expect(graph.outgoing.get("function:cart.ts#clear")?.map(({ kind, to }) => [kind, to])).toEqual([
    ["READS", "property:cart.ts#Box.total"],
    ["TYPE_DEPENDS_ON", "class:cart.ts#Box"],
    ["WRITES", "property:cart.ts#Box%23total"],
  ]);
  expect(graph.incoming.get("property:cart.ts#slots.0")?.map(({ from, kind }) => [from, kind]))
    .toEqual([["function:cart.ts#first", "READS"]]);
  expect(graph.incoming.get("property:cart.ts#Counter%23%23count")?.map(({ kind }) => kind))
    .toEqual(["READS", "WRITES"]);
});
