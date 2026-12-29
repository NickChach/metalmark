import { expect, test } from "vitest";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

function analyse(code: string[]) {
  using dir = createTempDirectory("symbol-keys");
  const config = writeTypeScriptProject(dir.path, { compilerOptions: { strict: true, types: [], target: "es2022" } },
    { "main.ts": code.join("\n") });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  return result;
}

test("verifies symbol and receiver independently, including aliases and shadowing", () => {
  const result = analyse([
    "export function compare(s: string, a: string[], injected: Iterable<string>) {",
    "  s[Symbol.iterator]();",
    "  const S = globalThis.Symbol; const key: typeof Symbol.iterator = S.iterator; s[key]();",
    "  [1][Symbol.iterator]();",
    "  new Set()[Symbol.iterator]();",
    "  /abc/[Symbol.match](s);",
    "  a[Symbol.iterator]();",
    "  injected[Symbol.iterator]();",
    "  const modified = [1]; modified[Symbol.iterator] = () => [2].values(); modified[Symbol.iterator]();",
    "}",
    "export function fake(Symbol: SymbolConstructor, text: string) { text[Symbol.iterator](); }",
    "export function arbitrary(key: symbol, obj: Record<symbol, () => void>) { obj[key](); obj[Symbol('iterator')](); }",
  ]);
  const sites = result.unresolvedCalls!.filter(s => s.evidence?.wellKnownSymbol || s.evidence?.basis === "computed-access");
  expect(sites.map(s => [s.line, s.destination, s.evidence?.wellKnownSymbol])).toEqual([
    ...[2, 3, 4, 5].map(line => [line, "standard-library", "iterator"]),
    [6, "standard-library", "match"],
    ...[7, 8, 9].map(line => [line, "dynamic", "iterator"]),
    ...[11, 12, 12].map(line => [line, "dynamic", undefined]),
  ]);
});

test("links concrete symbol methods while keeping injected objects and string keys distinct", () => {
  const result = analyse([
    "export class C { [Symbol.iterator]() { return 1 } ['[Symbol.iterator]']() { return 2 } }",
    "new C()[Symbol.iterator]();",
    "new C()['[Symbol.iterator]']();",
    "const local = { [Symbol.iterator]() { return 3 } }; local[Symbol.iterator]();",
    "export function injected(c: C) { c[Symbol.iterator](); }",
  ]);
  expect(result.calls.filter(s => s.calleeId.startsWith("method:")).map(s => [s.line, s.calleeId])).toEqual([
    [2, "method:main.ts#C%23[Symbol.iterator]"],
    [3, 'method:main.ts#C%23"[Symbol.iterator]"'],
    [4, "method:main.ts#local.[Symbol.iterator]"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[5, "dynamic"]]);
});

test("does not claim native provenance after replacing a prototype method", () => {
  const result = analyse([
    "export {}; declare const custom: String[typeof Symbol.iterator]; String.prototype[Symbol.iterator] = custom;",
    "'x'[Symbol.iterator]();",
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[2, "dynamic"]]);
});

test("follows a static implementation and a returned object, and rejects an instance replacement", () => {
  const result = analyse([
    "export class C { static [Symbol.hasInstance](value: unknown) { return !!value } }",
    "C[Symbol.hasInstance](0);",
    "function make() { return { [Symbol.iterator]() { return 1 } } }",
    "make()[Symbol.iterator]();",
    "class Replaced { [Symbol.iterator]() { return 2 } constructor() { this[Symbol.iterator] = () => 3 } }",
    "new Replaced()[Symbol.iterator]();",
  ]);
  expect(result.calls.filter(s => s.calleeId.startsWith('method:')).map(s => s.calleeId)).toEqual([
    "method:main.ts#C.[Symbol.hasInstance]", "method:main.ts#make::<return>.[Symbol.iterator]",
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[6, "dynamic"]]);
});

test("writes through conditional copies invalidate each possible receiver", () => {
  const result = analyse([
    "class C { [Symbol.iterator](){return 1} }",
    "export function run(flag:boolean){",
    " const a=[1], b=[2]; const alias=flag?a:b; alias[Symbol.iterator]=()=>[3].values();",
    " a[Symbol.iterator](); b[Symbol.iterator]();",
    " const c=new C(); const other=flag?c:new C(); other[Symbol.iterator]=()=>2;",
    " c[Symbol.iterator]();",
    " [4][Symbol.iterator]();",
    "}",
  ]);
  expect(result.unresolvedCalls?.filter(s => s.evidence?.wellKnownSymbol).map(s => [s.line,s.destination]))
    .toEqual([[4,"dynamic"], [4,"dynamic"], [6,"dynamic"], [7,"standard-library"]]);
  expect(result.calls.some(c => c.calleeId.includes("[Symbol.iterator]"))).toBe(false);
});

test("replacement objects invalidate prototype certainty without losing construction", () => {
  const result = analyse([
    "export {}; class C { constructor(){return { [Symbol.iterator](){return 1} }} [Symbol.iterator](){return 2} }",
    "new C()[Symbol.iterator]();",
  ]);
  expect(result.calls.map(s => s.calleeId)).toEqual(["class:main.ts#C"]);
  expect(result.unresolvedCalls).toMatchObject([{ line: 2, destination: "dynamic", evidence: { wellKnownSymbol: "iterator" } }]);
});

test("propagates writes through property arguments to local methods and native iterators", () => {
  const result = analyse([
    "export {}; const service = { run() {} }; const items = [1];",
    "const box = { service, values: items };",
    "function replace(s: { run(): void }) { s.run = () => {}; }",
    "function mutate(xs: number[]) { xs[Symbol.iterator] = () => [3].values(); }",
    "replace(box.service); mutate(box['values']);",
    "service.run();",
    "items[Symbol.iterator]();",
    "[2][Symbol.iterator]();",
  ]);
  expect(result.calls.some(c => c.calleeId === 'method:main.ts#service.run')).toBe(false);
  expect(result.unresolvedCalls?.filter(c => c.line >= 6).map(c => [c.line, c.destination]))
    .toEqual([[6, "dynamic"], [7, "dynamic"], [8, "standard-library"]]);
});
