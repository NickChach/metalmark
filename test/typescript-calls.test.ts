import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../src/dependency-traversal.ts";
import { resolveTypeScriptCalls } from "../src/typescript-calls.ts";
import { buildTypeScriptGraph } from "../src/typescript-graph.ts";
import { listTypeScriptSymbols } from "../src/typescript-symbols.ts";

function writeProject(directory: string, files: Record<string, string>) {
  const configPath = join(directory, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }));
  for (const [name, source] of Object.entries(files)) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  return configPath;
}

test("maps aliases, re-exports and overloads to their original function IDs at each call site", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeProject(fixture.path, {
    "pricing.ts": [
      "export function calculatePrice(n: number): number;",
      "export function calculatePrice(n: string): number;",
      "export function calculatePrice(n: string | number) { return Number(n); }",
    ].join("\n"),
    "barrel.ts": 'export { calculatePrice as quote } from "./pricing";',
    "other.ts": "export default function calculatePrice() { return 0; }",
    "checkout.ts": [
      'import { quote as price } from "./barrel";',
      'import * as rates from "./barrel";',
      'import otherPrice from "./other";',
      "export function checkout(n = otherPrice()) {",
      "  price(n);",
      '  rates.quote("1");',
      "  (price)?.(2);",
      "  checkout(n);",
      "}",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  const callerId = "function:checkout.ts#checkout";
  const call = (calleeId: string, line: number, column: number) => ({
    callerId, calleeId, file: "checkout.ts", line, column,
  });
  expect(calls).toEqual([
    call("function:other.ts#calculatePrice", 4, 30),
    call("function:pricing.ts#calculatePrice", 5, 3),
    call("function:pricing.ts#calculatePrice", 6, 3),
    call("function:pricing.ts#calculatePrice", 7, 3),
    call(callerId, 8, 3),
  ]);
  const ids = new Set(listTypeScriptSymbols(configPath).symbols.map(symbol => symbol.id));
  for (const { callerId, calleeId } of calls) {
    expect(ids.has(callerId) && ids.has(calleeId)).toBe(true);
  }
});

test("respects shadowing, nested execution scopes and the local project boundary", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeProject(fixture.path, {
    "node_modules/catalog/index.d.ts": "export declare function lookup(): void;",
    "checkout.ts": [
      'import { lookup } from "catalog";',
      "function price() {}",
      "function checkout() {",
      "  { const price = () => {}; price(); }",
      "  function nested() { price(); }",
      "  const callback = () => price();",
      "  const item = { method() { price(); } };",
      "  class Invoice { total = price(); }",
      "  const indirect = price; indirect();",
      "  lookup(); missing();",
      "  price();",
      "}",
      "function shadow(price: typeof checkout) { price(); }",
      "price();",
    ].join("\n"),
  });

  expect(resolveTypeScriptCalls(configPath)).toEqual({
    configPath,
    calls: [{
      callerId: "function:checkout.ts#checkout",
      calleeId: "function:checkout.ts#price",
      file: "checkout.ts",
      line: 11,
      column: 3,
    }],
  });
});

test("resolves statically named calls through namespace re-exports and expression wrappers", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeProject(fixture.path, {
    "pricing.ts": "export function price() {}",
    "barrel.ts": 'export * as rates from "./pricing";',
    "checkout.ts": [
      'import * as ns from "./pricing";',
      'import * as barrel from "./barrel";',
      'import { rates } from "./barrel";',
      'import { price } from "./pricing";',
      "export function checkout() {",
      '  ns["price"]();',
      "  (ns).price();",
      "  barrel.rates.price();",
      '  barrel["rates"]["price"]();',
      "  rates.price();",
      "  price!();",
      "  (price satisfies typeof price)();",
      "  const indirect = ns; indirect.price();",
      "}",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls).toEqual([6, 7, 8, 9, 10, 11, 12].map(line => ({
    callerId: "function:checkout.ts#checkout",
    calleeId: "function:pricing.ts#price",
    file: "checkout.ts",
    line,
    column: 3,
  })));
});

test("uses the selected signature when ambient overloads live in different files", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeProject(fixture.path, {
    "numeric.d.ts": "declare function convert(value: number): number;",
    "text.d.ts": "declare function convert(value: string): string;",
    "checkout.ts": [
      '/// <reference path="./numeric.d.ts" />',
      '/// <reference path="./text.d.ts" />',
      'export function label() { return convert("label"); }',
      "export function amount() { return convert(3); }",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId }) => [callerId, calleeId])).toEqual([
    ["function:checkout.ts#label", "function:text.d.ts#convert"],
    ["function:checkout.ts#amount", "function:numeric.d.ts#convert"],
  ]);
});

test("visits computed method names and superclass expressions in the outer function", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeProject(fixture.path, {
    "checkout.ts": [
      'function key() { return "item"; }',
      "function makeBase() { return class {}; }",
      "function nested() {}",
      "export function build() {",
      "  const item = { [key()]() { nested(); } };",
      "  return class extends makeBase() { value = nested(); };",
      "}",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    ["function:checkout.ts#build", "function:checkout.ts#key", 5],
    ["function:checkout.ts#build", "function:checkout.ts#makeBase", 6],
  ]);
});

test("traces calls through top-level variables and references from const function aliases", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-variable-calls-"));
  const configPath = writeProject(fixture.path, {
    "pricing.ts": [
      "export function calculatePrice() {}",
      "export const { quote } = { quote: () => {} };",
    ].join("\n"),
    "checkout.ts": [
      'import * as pricing from "./pricing";',
      'const price = pricing["calculatePrice"];',
      "const wrapped = (() => { price(); const nested = () => price(); });",
      "let current = pricing.calculatePrice;",
      "export function checkout() {",
      "  price();",
      "  wrapped();",
      "  current();",
      "  pricing.quote?.();",
      "}",
    ].join("\n"),
  });

  const checkout = "function:checkout.ts#checkout";
  const price = "variable:checkout.ts#price";
  const wrapped = "variable:checkout.ts#wrapped";
  const helper = "function:pricing.ts#calculatePrice";
  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    [wrapped, price, 3],
    [checkout, price, 6],
    [checkout, wrapped, 7],
    [checkout, "variable:checkout.ts#current", 8],
    [checkout, "variable:pricing.ts#quote", 9],
  ]);

  const graph = buildTypeScriptGraph(configPath);
  const reference = {
    from: price, kind: "REFERENCES", to: helper,
    evidence: [{ file: "checkout.ts", line: 2, column: 15 }],
  };
  expect(graph.edges.filter(({ kind }) => kind === "REFERENCES")).toEqual([reference]);
  expect(findDependents(graph, [helper]).dependents.find(({ id }) => id === checkout)).toEqual({
    id: checkout,
    targetId: helper,
    distance: 2,
    path: [{
      from: checkout, kind: "CALLS", to: price,
      evidence: [{ file: "checkout.ts", line: 6, column: 3 }],
      parallelEdges: [{
        from: checkout, kind: "READS", to: price,
        evidence: [{ file: "checkout.ts", line: 6, column: 3 }],
      }],
    }, reference],
  });
});

test("traces class method calls to their declared targets and through their bodies", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-method-calls-"));
  const configPath = writeProject(fixture.path, {
    "service.ts": [
      "export function helper() {}",
      'const dynamic = "dynamic";',
      "export class Service {",
      "  run(value: number): void;",
      "  run(value: string): void;",
      "  run(value: number | string) { helper(); this.#log(); }",
      "  stop() {}",
      "  static run() {}",
      "  static create() { return new Service(); }",
      "  #log() {}",
      '  ["named"]() { this["run"](0); }',
      "  [7]() {}",
      "  [dynamic]() {}",
      "}",
      "export class Child extends Service {",
      "  override run(value: number | string) { super.run(0); }",
      "}",
      "export class Other { run(value: number) {} }",
      "export interface Contract { run(value: number): void }",
    ].join("\n"),
    "checkout.ts": [
      'import { Child, Service, Other, type Contract } from "./service";',
      "export function checkout(service: Service) {",
      "  service.run(0);",
      "  Service.run();",
      "  Service.create();",
      "  service[7]();",
      "}",
      "export function checkChild(child: Child) { child.run(0); }",
      "export function checkContract(service: Contract) { service.run(0); }",
      "export function checkUnion(service: Service | Other) { service.run(0); }",
      'export function checkComputed(service: Service, key: "named") { service[key](); }',
    ].join("\n"),
  });

  const checkout = "function:checkout.ts#checkout";
  const checkChild = "function:checkout.ts#checkChild";
  const helper = "function:service.ts#helper";
  const run = "method:service.ts#Service%23run";
  const childRun = "method:service.ts#Child%23run";
  const named = "method:service.ts#Service%23named";
  const staticRun = "method:service.ts#Service.run";
  expect(resolveTypeScriptCalls(configPath).calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line]))
    .toEqual([
      [checkout, run, 3],
      [checkout, staticRun, 4],
      [checkout, "method:service.ts#Service.create", 5],
      [checkout, "method:service.ts#Service%237", 6],
      [checkChild, childRun, 8],
      [run, helper, 6],
      [run, "method:service.ts#Service%23%23log", 6],
      [named, run, 11],
      [childRun, run, 16],
    ]);

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.nodes.filter(({ id }) => id === run || id === staticRun)).toMatchObject([
    { id: run, name: "Service#run", kind: "method", line: 6 },
    { id: staticRun, name: "Service.run", kind: "method", line: 8 },
  ]);
  expect(findDependents(graph, [helper]).dependents.map(({ id, distance }) => [id, distance])).toEqual([
    [run, 1], [checkout, 2], [childRun, 2], [named, 2], [checkChild, 3],
  ]);
});
