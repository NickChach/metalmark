import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { singleFileProject } from "../../../fixtures/single-file-project.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";

test("finds value dependencies through wrapped and optional literal keys", () => {
  using fixture = createTempDirectory("bracket-impact");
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
