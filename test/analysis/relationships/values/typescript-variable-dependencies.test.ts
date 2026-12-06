import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/typescript-graph.ts";
import { singleFileProject } from "../../../fixtures/single-file-project.ts";
import { writeFixtureFiles } from "../../../fixtures/write-fixture-files.ts";

test("reads a namespace export when assigning it to a local binding", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-namespace-assignment-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ files: ["entry.ts"] }),
    "model.ts": "export let count = 1, unrelated = 2;",
    "barrel.ts": 'export { count as total, unrelated } from "./model";',
    "entry.ts": [
      'import * as model from "./barrel";',
      "let local = 0;",
      'export function refresh() { ({ ["total" as const]: local } = model); }',
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  expect(graph.outgoing.get("function:entry.ts#refresh")?.map(({ kind, to }) => [kind, to])).toEqual([
    ["READS", "variable:model.ts#count"],
    ["WRITES", "variable:entry.ts#local"],
  ]);
});

test("finds bound functions and their callers through impact", () => {
  using fixture = singleFileProject("entry.ts", [
    "export function compute(input: number) { return input + 1; }",
    "export const bound = compute.bind(undefined, 4);",
    'export const bracketBound = (compute)["bind"](undefined, 5);',
    "export const run = () => bound();",
  ]);

  const graph = buildTypeScriptGraph(fixture.configPath);
  const { dependents } = findDependents(graph, ["function:entry.ts#compute"]);
  expect(dependents.map(({ id, path }) => [id, path.map(({ kind }) => kind)])).toEqual([
    ["variable:entry.ts#bound", ["REFERENCES"]],
    ["variable:entry.ts#bracketBound", ["REFERENCES"]],
    ["variable:entry.ts#run", ["CALLS", "REFERENCES"]],
  ]);
});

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
    ["property:checkout.ts#snapshot.taxRate", "READS", 5],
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
  using fixture = singleFileProject("entry.ts", [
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
  ]);

  const graph = buildTypeScriptGraph(fixture.configPath);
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
  using fixture = singleFileProject("cart.ts", [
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
  ]);
  const graph = buildTypeScriptGraph(fixture.configPath);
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
    ["READS", "class:cart.ts#Box"],
    ["READS", "property:cart.ts#Box.total"],
    ["TYPE_DEPENDS_ON", "class:cart.ts#Box"],
    ["WRITES", "property:cart.ts#Box%23total"],
  ]);
  expect(graph.incoming.get("property:cart.ts#slots.0")?.map(({ from, kind }) => [from, kind]))
    .toEqual([["function:cart.ts#first", "READS"]]);
  expect(graph.incoming.get("property:cart.ts#Counter%23%23count")?.map(({ from, kind }) => [from, kind]))
    .toEqual([
      ["class:cart.ts#Counter", "READS"],
      ["class:cart.ts#Counter", "WRITES"],
      ["method:cart.ts#Counter%23add", "READS"],
      ["method:cart.ts#Counter%23add", "WRITES"],
    ]);
});

test("finds value dependencies through wrapped and optional literal keys", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-bracket-impact-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { strict: true, module: "esnext", moduleResolution: "bundler" },
    files: ["entry.ts"],
  }));
  writeFileSync(join(fixture.path, "model.ts"), [
    "export interface Cart { total: number }",
    "export const state: Cart = { total: 0 };",
    "export function rate(): number { return 1; }",
    "export enum Mode { Fast }",
  ].join("\n"));
  writeFileSync(join(fixture.path, "entry.ts"), [
    'import * as ns from "./model";',
    'function read(): number { return ns.state[("total")]; }',
    'function write(): void { ns.state[("total")]++; }',
    'function optional(cart?: ns.Cart): number | undefined { return cart?.["total"]; }',
    'const callback = ns[("rate")];',
    'function mode(): number { return ns.Mode[("Fast")]; }',
    'function ambiguous(cart: ns.Cart | { total: number }): number { return cart[("total")]; }',
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const dependents = (target: string, kind: "READS" | "WRITES" | "REFERENCES") =>
    findDependents(graph, [target], undefined, { edgeKinds: new Set([kind]) }).dependents.map(({ id }) => id);
  const total = "property:model.ts#Cart%23total";
  expect(dependents(total, "READS")).toEqual([
    "function:entry.ts#optional", "function:entry.ts#read", "function:entry.ts#write",
  ]);
  expect(dependents(total, "WRITES")).toEqual(["function:entry.ts#write"]);
  expect(dependents("function:model.ts#rate", "REFERENCES")).toEqual(["variable:entry.ts#callback"]);
  expect(dependents("enum-member:model.ts#Mode.Fast", "READS")).toEqual(["function:entry.ts#mode"]);
  expect(dependents("enum:model.ts#Mode", "READS")).toEqual(["function:entry.ts#mode"]);
});

test("tracks property access and method calls with signed numeric keys", () => {
  using fixture = singleFileProject("entry.ts", [
    'interface Slots { [key: number]: number; "-1": number; 0: number; 1: number }',
    'class Table { ["-1"](): number { return 1; } }',
    'function read(slots: Slots): number { return slots[-1]; }',
    'function write(slots: Slots): void { slots[(+1)]++; }',
    'function zero(slots: Slots): number { return slots[-0]; }',
    'function dynamic(slots: Slots, key: number): number { return slots[-key]; }',
    'function call(table?: Table): number | undefined { return table?.[-0x1](); }',
    'function wrapped(slots: Slots): number { return slots[-(1 satisfies number)]; }',
    'function asserted(table?: Table): number | undefined { return table?.[(-1 as const)!](); }',
  ], { strict: true });

  const graph = buildTypeScriptGraph(fixture.configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const incoming = (target: string) => graph.incoming.get(target)?.map(({ from, kind }) => [from, kind]);
  expect(incoming("property:entry.ts#Slots%23-1")).toEqual([
    ["function:entry.ts#read", "READS"],
    ["function:entry.ts#wrapped", "READS"],
  ]);
  expect(incoming("property:entry.ts#Slots%231")).toEqual([
    ["function:entry.ts#write", "READS"],
    ["function:entry.ts#write", "WRITES"],
  ]);
  expect(incoming("property:entry.ts#Slots%230")).toEqual([["function:entry.ts#zero", "READS"]]);
  const method = "method:entry.ts#Table%23-1";
  expect(incoming(method)).toEqual([["function:entry.ts#asserted", "CALLS"], ["function:entry.ts#call", "CALLS"]]);
});

test("traces property impact through indexed methods and their callers", () => {
  using fixture = singleFileProject("sales.ts", [
    "interface Model { price: number }",
    "declare const model: Model;",
    "class Sales { total() { return model.price; } }",
    "function page() { return new Sales().total(); }",
  ]);

  const graph = buildTypeScriptGraph(fixture.configPath);
  const price = "property:sales.ts#Model%23price";
  const method = "method:sales.ts#Sales%23total";
  const sales = "class:sales.ts#Sales";
  const page = "function:sales.ts#page";
  expect(graph.incoming.get(price)?.map(({ from, kind }) => [from, kind])).toEqual([
    [sales, "READS"],
    [method, "READS"],
  ]);
  expect(graph.outgoing.get(page)?.map(({ kind, to }) => [kind, to])).toEqual([
    ["CALLS", sales],
    ["CALLS", method],
  ]);
  expect(findDependents(graph, [price]).dependents.find(({ id }) => id === page))
    .toMatchObject({ distance: 2, path: [{ kind: "CALLS", to: sales }, { kind: "READS", to: price }] });
});

test("resolves static object binding keys to the source property", () => {
  using fixture = singleFileProject("model.ts", [
    "interface Model { price: number; tax: number }",
    "interface Order { model: Model }",
    "declare const model: Model;",
    "function pick({ price }: Model) { return price; }",
    "function read() { const { price: amount } = model; return amount; }",
    'function nested({ model: { ["price"]: price = 0 } }: Order) { return price; }',
    "function rest({ ...other }: Model) { return other; }",
    'function dynamic(key: "price", model: Model) { const { [key]: value } = model; return value; }',
    "const { price: amount, tax } = model;",
  ], { strict: true });

  const graph = buildTypeScriptGraph(fixture.configPath);
  const price = "property:model.ts#Model%23price";
  const reads = (id: string) => graph.incoming.get(id)?.map(({ from, kind, evidence }) =>
    [from, kind, evidence.map(({ line }) => line)]);
  expect(reads(price)).toEqual([
    ["function:model.ts#nested", "READS", [6]],
    ["function:model.ts#pick", "READS", [4]],
    ["function:model.ts#read", "READS", [5]],
    ["variable:model.ts#amount", "READS", [9]],
  ]);
  expect(reads("property:model.ts#Order%23model")).toEqual([["function:model.ts#nested", "READS", [6]]]);
  expect(reads("property:model.ts#Model%23tax")).toEqual([["variable:model.ts#tax", "READS", [9]]]);
});

test("attributes nested destructuring defaults to the bindings they supply", () => {
  using fixture = singleFileProject("model.ts", [
    "function price() { return 1; }",
    "const rate = 2;",
    "declare const options: [{ first?: () => number; second: number }?, string?];",
    "const [{ first = price, second } = { second: rate }, third] = options;",
  ], { strict: true });

  const graph = buildTypeScriptGraph(fixture.configPath);
  const inputs = [
    ["function:model.ts#price", "REFERENCES", ["first"]],
    ["variable:model.ts#rate", "READS", ["first", "second"]],
    ["variable:model.ts#options", "READS", ["first", "second", "third"]],
  ] as const;
  for (const [target, kind, bindings] of inputs) {
    expect(graph.incoming.get(target)?.map(edge => [edge.kind, edge.from])).toEqual(
      bindings.map(name => [kind, `variable:model.ts#${name}`]),
    );
  }
});

test("keeps private and quoted public member keys distinct", () => {
  using fixture = singleFileProject("box.ts", [
    "class Box {",
    "  #id = 1;",
    "  '#id' = 'label';",
    "  privateId() { return this.#id; }",
    "  publicId() { return this['#id']; }",
    "}",
  ], { target: "es2022" });

  const graph = buildTypeScriptGraph(fixture.configPath);
  const privateId = "property:box.ts#Box%23%23id";
  const publicId = 'property:box.ts#Box%23"%23id"';
  expect(graph.nodes.filter(node => node.kind === "property")).toEqual([
    expect.objectContaining({ id: publicId, inferredType: "string", line: 3 }),
    expect.objectContaining({ id: privateId, inferredType: "number", line: 2 }),
  ]);
  expect(graph.incoming.get(privateId)?.map(({ from }) => from))
    .toEqual(["class:box.ts#Box", "method:box.ts#Box%23privateId"]);
  expect(graph.incoming.get(publicId)?.map(({ from }) => from))
    .toEqual(["class:box.ts#Box", "method:box.ts#Box%23publicId"]);
});
