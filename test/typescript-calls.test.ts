import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { resolveTypeScriptCalls } from "../src/typescript-calls.ts";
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
