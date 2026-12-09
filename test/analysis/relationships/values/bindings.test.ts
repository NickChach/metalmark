import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { singleFileProject } from "../../../fixtures/single-file-project.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

test("reads a namespace export when assigning it to a local binding", () => {
  using fixture = createTempDirectory("namespace-assignment");
  const configPath = writeTypeScriptProject(fixture.path, { files: ["entry.ts"] }, {
    "model.ts": "export let count = 1, unrelated = 2;",
    "barrel.ts": 'export { count as total, unrelated } from "./model";',
    "entry.ts": [
      'import * as model from "./barrel";',
      "let local = 0;",
      'export function refresh() { ({ ["total" as const]: local } = model); }',
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath);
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
  using fixture = createTempDirectory("inferred-bindings");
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
  using fixture = createTempDirectory("variable-graph");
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
