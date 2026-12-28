import { expect, test } from "vitest";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { listTypeScriptSymbols } from "../../../../src/analysis/symbols/typescript-symbols.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";
import { checkoutConfig } from "./checkout-config.ts";

test("resolves default expressions via direct imports, namespace members and a barrel", () => {
  using fixture = createTempDirectory("default-callables");
  const config = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "arrow.ts": "export default ((n: number) => n + 1);",
    "expression.ts": "export default (function f(n: number) { return n + 1; });",
    "barrel.ts": 'export { default as first } from "./arrow"; export { default as second } from "./expression";',
    "checkout.ts": [
      'import { first, second } from "./barrel";',
      'import * as ns from "./arrow";',
      'import direct from "./expression";',
      "export function use(input: typeof direct) {",
      "  first(1); second(2); ns.default(3); direct(4);",
      "  input(5);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const arrow = "function:arrow.ts#<file>::default", expression = "function:expression.ts#<file>::default";
  expect(result.calls.map(s => [s.line, s.column, s.calleeId])).toEqual([
    [5, 3, arrow], [5, 13, expression], [5, 24, arrow], [5, 39, expression],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[6, "dynamic"]]);
});

test("maps aliases, re-exports and overloads to their original function IDs at each call site", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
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

test("resolves statically named calls through namespace re-exports and expression wrappers", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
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
      "  let mutable = ns; mutable.price();",
      "}",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(line => ({
    callerId: "function:checkout.ts#checkout",
    calleeId: "function:pricing.ts#price",
    file: "checkout.ts",
    line,
    column: line === 13 ? 24 : 3,
  })));
});

test("uses the selected signature when ambient overloads live in different files", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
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

test("resolves calls through top-level variable bindings", () => {
  using fixture = createTempDirectory("variable-calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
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
    [wrapped, price, 3],
    [checkout, price, 6],
    [checkout, wrapped, 7],
    [checkout, "variable:checkout.ts#current", 8],
    [checkout, "variable:pricing.ts#quote", 9],
    ["variable:checkout.ts#wrapped::nested", price, 3],
  ]);
});

test("resolves wrapped awaited import literals against the actual module exports", () => {
  using fixture = createTempDirectory("wrapped-imports");
  const config = writeTypeScriptProject(fixture.path, { ...checkoutConfig, files: ["checkout.ts", "lib.ts", "other.ts"] }, {
    "lib.ts": "export function work() {}",
    "other.ts": "export function work() {}",
    "checkout.ts": [
      'export async function inline() { (await import(("./lib"))).work(); }',
      'export async function lazy() { const mod = await import("./lib" as const); mod["work"](); }',
      'export async function typed() { const mod: typeof import("./lib") = await import(("./lib")); mod.work(); }',
      'export async function wrong() { const mod: typeof import("./other") = await import(("./lib")); mod.work(); }',
      'export async function mutable() { let mod = await import(("./lib")); mod.work(); }',
    ].join("\n"),
  });
  const report = resolveTypeScriptCalls(config);
  expect(report.diagnostics).toBeUndefined();
  expect(report.calls.map(({ callerId, calleeId }) => [callerId, calleeId])).toEqual([
    ["function:checkout.ts#inline", "function:lib.ts#work"],
    ["function:checkout.ts#lazy", "function:lib.ts#work"],
    ["function:checkout.ts#typed", "function:lib.ts#work"],
  ]);
});
