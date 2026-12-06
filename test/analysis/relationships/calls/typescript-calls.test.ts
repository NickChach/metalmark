import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { listTypeScriptSymbols } from "../../../../src/analysis/symbols/typescript-symbols.ts";
import { writeFixtureFiles } from "../../../fixtures/write-fixture-files.ts";

function writeCheckoutProject(directory: string, files: Record<string, string>): string {
  writeFixtureFiles(directory, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: ["checkout.ts"],
    }),
    ...files,
  });
  return join(directory, "tsconfig.json");
}

test("maps aliases, re-exports and overloads to their original function IDs at each call site", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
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
  const configPath = writeCheckoutProject(fixture.path, {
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
    diagnostics: [{
      code: "TS2304", severity: "error", message: "Cannot find name 'missing'.",
      file: "checkout.ts", line: 10, column: 13,
    }],
    calls: [{
      callerId: "function:checkout.ts#checkout",
      calleeId: "function:checkout.ts#price",
      file: "checkout.ts",
      line: 11,
      column: 3,
    }],
  });
});

test("attributes calls inside inline callbacks to their enclosing symbols", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-inline-callbacks-"));
  const configPath = writeCheckoutProject(fixture.path, {
    "pricing.ts": "export function formatAmount(amount: number) { return amount.toFixed(2); }",
    "checkout.ts": [
      'import { formatAmount as format } from "./pricing";',
      "export function formatAll(amounts: number[]) {",
      "  return amounts.map(amount => format(amount));",
      "}",
      "export class Formatter {",
      "  groups(groups: number[][]) {",
      "    return groups.map((function formatGroup(group) {",
      "      return group.map(amount => format(amount));",
      "    }));",
      "  }",
      "}",
      "export const deferred = new Promise(resolve => resolve(format(0)));",
      "export const shadowed = [(n: number) => n].map(format => format(0));",
    ].join("\n"),
  });

  expect(resolveTypeScriptCalls(configPath).calls.map(({ callerId, calleeId, line, column }) => (
    [callerId, calleeId, line, column]
  ))).toEqual([
    ["function:checkout.ts#formatAll", "function:pricing.ts#formatAmount", 3, 32],
    ["method:checkout.ts#Formatter%23groups", "function:pricing.ts#formatAmount", 8, 34],
    ["variable:checkout.ts#deferred", "function:pricing.ts#formatAmount", 12, 56],
  ]);
});

test("resolves statically named calls through namespace re-exports and expression wrappers", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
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
      '  ns[("price")]();',
      '  barrel[("rates")][("price")]();',
      "}",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls).toEqual([6, 7, 8, 9, 10, 11, 12, 14, 15].map(line => ({
    callerId: "function:checkout.ts#checkout",
    calleeId: "function:pricing.ts#price",
    file: "checkout.ts",
    line,
    column: 3,
  })));
});

test("uses the selected signature when ambient overloads live in different files", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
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
  const configPath = writeCheckoutProject(fixture.path, {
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

test("attributes class initialization calls to the top-level class", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
    "checkout.ts": [
      "class Base {}",
      "function chooseBase() { return Base; }",
      "function initialize() {}",
      "function stored() {}",
      "function decorate() { return (_target: unknown) => {}; }",
      "@decorate()",
      "class Child extends chooseBase() {",
      "  static {",
      "    initialize();",
      "    const later = () => stored();",
      "  }",
      "}",
    ].join("\n"),
  });

  const { calls, diagnostics } = resolveTypeScriptCalls(configPath);
  expect(diagnostics).toBeUndefined();
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    ["class:checkout.ts#Child", "function:checkout.ts#decorate", 6],
    ["class:checkout.ts#Child", "function:checkout.ts#chooseBase", 7],
    ["class:checkout.ts#Child", "function:checkout.ts#initialize", 9],
  ]);
});

test("attributes decorator factory calls on class members to the class", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
    "checkout.ts": [
      "function decorate() { return (_value: unknown, _context: unknown) => {}; }",
      "function initialize() { return 1; }",
      "export class Service {",
      "  @decorate()",
      "  field = initialize();",
      "  @decorate()",
      "  run() { return this.field; }",
      "  @decorate()",
      "  get extra() { return this.field; }",
      "}",
    ].join("\n"),
  });

  const { calls, diagnostics } = resolveTypeScriptCalls(configPath);
  expect(diagnostics).toBeUndefined();
  expect(calls.filter(({ calleeId }) => calleeId === "function:checkout.ts#decorate")).toEqual(
    [4, 6, 8].map(line => ({
      callerId: "class:checkout.ts#Service", calleeId: "function:checkout.ts#decorate",
      file: "checkout.ts", line, column: 4,
    })),
  );
});

test("attributes calls in nested destructuring defaults to the bindings they supply", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
    "checkout.ts": [
      "function leaf() { return 1; }",
      "function pair(): [number?, number?] { return []; }",
      "function source(): { pair?: [number?, number?]; sibling: number } { return { sibling: 0 }; }",
      "const { pair: [a = leaf(), b] = pair(), sibling } = source();",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId }) => [callerId, calleeId])).toEqual([
    ["variable:checkout.ts#a", "function:checkout.ts#leaf"],
    ["variable:checkout.ts#a", "function:checkout.ts#pair"],
    ["variable:checkout.ts#b", "function:checkout.ts#pair"],
    ["variable:checkout.ts#a", "function:checkout.ts#source"],
    ["variable:checkout.ts#b", "function:checkout.ts#source"],
    ["variable:checkout.ts#sibling", "function:checkout.ts#source"],
  ]);
});

test("resolves calls through top-level variable bindings", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-variable-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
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
  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    [wrapped, price, 3],
    [checkout, price, 6],
    [checkout, wrapped, 7],
    [checkout, "variable:checkout.ts#current", 8],
    [checkout, "variable:pricing.ts#quote", 9],
  ]);
});

test("traces class method calls to their declared targets and through their bodies", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-method-calls-"));
  const configPath = writeCheckoutProject(fixture.path, {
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
      '  service[("named")]();',
      "  service?.[((7))]();",
      "}",
      "export function checkChild(child: Child) { child.run(0); }",
      "export function checkContract(service: Contract) { service.run(0); }",
      'export function checkUnion(service: Service | Other) { service.run(0); service[("run")](0); }',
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
      [checkout, named, 7],
      [checkout, "method:service.ts#Service%237", 8],
      [checkChild, childRun, 10],
      [run, helper, 6],
      [run, "method:service.ts#Service%23%23log", 6],
      ["method:service.ts#Service.create", "class:service.ts#Service", 9],
      [named, run, 11],
      [childRun, run, 16],
    ]);
});
