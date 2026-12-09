import { expect, test } from "vitest";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

test("finds local type dependencies through inferred return types", () => {
  using fixture = createTempDirectory("inferred-types");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { strict: true }, files: ["checkout.ts"] }, {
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

  const graph = buildTypeScriptGraph(configPath);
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
  const impactGraph = buildTypeScriptGraph(configPath, {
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
  using fixture = createTempDirectory("inferred-types");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { strict: true }, files: ["checkout.ts"] }, {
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

  const graph = buildTypeScriptGraph(configPath);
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
  using fixture = createTempDirectory("getter-types");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { strict: true, types: [] }, files: ["reader.ts"] }, {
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
  const graph = buildTypeScriptGraph(configPath, {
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
  using fixture = createTempDirectory("inferred-types");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { strict: true }, files: ["checkout.ts"] }, {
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

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.edges.filter(({ from, kind }) => from.includes(":checkout.ts#") && kind === "TYPE_DEPENDS_ON")
    .map(({ from, to }) => [from, to])).toEqual([
    ["property:checkout.ts#callbacks.first", "interface:model.ts#First"],
    ["property:checkout.ts#callbacks.second", "interface:model.ts#Second"],
    ["variable:checkout.ts#callbacks", "interface:model.ts#First"],
    ["variable:checkout.ts#callbacks", "interface:model.ts#Second"],
  ]);
});
