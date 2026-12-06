import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildTypeScriptGraph } from "../../../src/analysis/typescript-graph.ts";
import { listTypeScriptSymbols } from "../../../src/analysis/symbols/typescript-symbols.ts";
import { singleFileProject } from "../../fixtures/single-file-project.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

test("reports parameter types for callable declarations regardless of return annotations or symbol indexing", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-parameters-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, target: "es2022", allowJs: true, checkJs: true },
      files: ["example.ts", "legacy.js"],
    }),
    "example.ts": [
      "interface Quote { cents: number }",
      "export function price(quote: Quote, fee = 5): number { return quote.cents + fee; }",
      "export function convert(value: string): string;",
      "export function convert(value: number): number;",
      "export function convert(value: string | number) { return value; }",
      "export function split(this: Quote, { cents }: Quote, ...args: string[]) {}",
      "export const count = async function* (times = 1) { yield times; };",
      "export const read: (quote: Quote) => number = quote => quote.cents;",
      "export class Reader {",
      "  constructor(public quote: Quote) {}",
      "  static make(label?: string): void {}",
      "  set current(next: Quote) {}",
      "  get current() { return this.quote; }",
      "}",
      "export const parser = {",
      "  parse(input: number) { return [input].map(item => item); },",
      "};",
      "export type Builder = new (quote: Quote) => Reader;",
      "export interface ReaderFactory {",
      "  (quote: Quote): Reader;",
      "  read(quote: Quote): number;",
      "}",
      "export default function (value: boolean) { return value; }",
    ].join("\n"),
    "legacy.js": [
      "/** @overload",
      " * @param {string} input",
      " * @returns {string}",
      " */",
      "/** @param {string | number} input */",
      "export function legacy(input) { return input; }",
      "/** @this {{ value: string }}",
      " * @param {number} count",
      " */",
      "export function repeat(count) { return this.value.repeat(count); }",
    ].join("\n"),
  });

  const { parameterSignatures } = listTypeScriptSymbols(configPath);
  expect(buildTypeScriptGraph(configPath).parameterSignatures).toEqual(parameterSignatures);
  expect(parameterSignatures.map(({ kind, name, parameters }) => [kind, name, parameters.map(({ type }) => type)])).toEqual([
    ["FunctionDeclaration", "price", ["Quote", "number"]],
    ["FunctionDeclaration", "convert", ["string"]],
    ["FunctionDeclaration", "convert", ["number"]],
    ["FunctionDeclaration", "convert", ["string | number"]],
    ["FunctionDeclaration", "split", ["Quote", "Quote", "string[]"]],
    ["FunctionExpression", undefined, ["number"]],
    ["FunctionType", undefined, ["Quote"]],
    ["ArrowFunction", undefined, ["Quote"]],
    ["Constructor", undefined, ["Quote"]],
    ["MethodDeclaration", "make", ["string | undefined"]],
    ["SetAccessor", "current", ["Quote"]],
    ["GetAccessor", "current", []],
    ["MethodDeclaration", "parse", ["number"]],
    ["ArrowFunction", undefined, ["number"]],
    ["ConstructorType", undefined, ["Quote"]],
    ["CallSignature", undefined, ["Quote"]],
    ["MethodSignature", "read", ["Quote"]],
    ["FunctionDeclaration", undefined, ["boolean"]],
    ["FunctionDeclaration", "legacy", ["string"]],
    ["FunctionDeclaration", "legacy", ["string | number"]],
    ["FunctionDeclaration", "repeat", ["{ value: string; }", "number"]],
  ]);
  expect(parameterSignatures[0]).toMatchObject({
    file: "example.ts", line: 2, column: 1, ownerIds: ["function:example.ts#price"],
    parameters: [{ name: "quote" }, { name: "fee", hasDefault: true }],
  });
  expect(parameterSignatures.find(({ name }) => name === "split")?.parameters).toMatchObject([
    { name: "this" }, { name: "{ cents }" }, { name: "args", rest: true },
  ]);
  expect(parameterSignatures.find(({ name }) => name === "make")).toMatchObject({
    ownerIds: ["method:example.ts#Reader.make"],
    parameters: [{ name: "label", optional: true }],
  });
  expect(parameterSignatures.filter(({ name }) => name === "legacy").map(({ line }) => line)).toEqual([1, 6]);
  expect(parameterSignatures.find(({ name }) => name === "repeat")?.parameters.map(({ name }) => name))
    .toEqual(["this", "count"]);
});

test("attributes parameter signatures in destructuring defaults to the affected bindings", () => {
  using fixture = singleFileProject("bindings.ts", [
    "declare const pair: [(n: number) => number, number] | [];",
    "const [callback = (count: number) => count, other = 0] = pair;",
    "const [first, second] = [(count: number) => count, 0] as const;",
    'declare const record: { nested: [{ run?: (n: number) => number; spare: number }]; outside: number };',
    'const { nested: [{ [((input: "run") => input)("run")]: keyed = (count: number) => count, spare }], outside } = record;',
  ], { strict: true });

  const { parameterSignatures } = listTypeScriptSymbols(fixture.configPath);
  expect(parameterSignatures.map(({ kind, line, ownerIds }) => ({ kind, line, ownerIds }))).toEqual([
    { kind: "FunctionType", line: 1, ownerIds: ["variable:bindings.ts#pair"] },
    { kind: "ArrowFunction", line: 2, ownerIds: ["variable:bindings.ts#callback"] },
    { kind: "ArrowFunction", line: 3, ownerIds: ["variable:bindings.ts#first", "variable:bindings.ts#second"] },
    { kind: "FunctionType", line: 4, ownerIds: ["variable:bindings.ts#record"] },
    { kind: "ArrowFunction", line: 5, ownerIds: ["variable:bindings.ts#keyed"] },
    { kind: "ArrowFunction", line: 5, ownerIds: ["variable:bindings.ts#keyed"] },
  ]);
  expect(buildTypeScriptGraph(fixture.configPath).parameterSignatures).toEqual(parameterSignatures);
});
