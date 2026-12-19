import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { DependencyEdge } from "../../../src/graph/dependency-graph.ts";
import { buildTypeScriptGraph, dependencyGraphOptions } from "../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

test("multiple collectors share a file node and retain the same edges without report details", () => {
  using fixture = createTempDirectory("shared-file-node");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: { module: "esnext", moduleResolution: "bundler" } }, {
    "entry.ts": 'import { create } from "./model"; create(); export const item = create();',
    "model.ts": "export interface Item { id: number } export function create(): Item { return { id: 1 }; }",
  });
  const full = buildTypeScriptGraph(config);
  const compact = buildTypeScriptGraph(config, dependencyGraphOptions);
  expect(compact.nodes.filter(node => node.id === "file:entry.ts")).toHaveLength(1);
  expect(compact.outgoing.get("file:entry.ts")?.map(edge => edge.kind)).toEqual(["CALLS", "IMPORTS"]);
  expect(compact.outgoing.get("variable:entry.ts#item")).toContainEqual(expect.objectContaining({
    kind: "TYPE_DEPENDS_ON", to: "interface:model.ts#Item",
  }));
  expect(compact.edges).toEqual(full.edges);
  expect(compact.parameterSignatures).toBeUndefined();
  expect(compact.nodes.some(node => "inferredType" in node)).toBe(false);
});

test("builds one typed edge per dependency and preserves call sites, recursion and isolated symbols", () => {
  using fixture = createTempDirectory("graph");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }));
  writeFileSync(join(fixture.path, "pricing.ts"), "export function calculatePrice() {}");
  writeFileSync(join(fixture.path, "checkout.ts"), [
    'import { calculatePrice as price } from "./pricing";',
    "function receipt() {}",
    "function checkout(again: boolean) {",
    "  price(); price();",
    "  if (again) checkout(false);",
    "}",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const checkout = "function:checkout.ts#checkout";
  const receipt = "function:checkout.ts#receipt";
  const price = "function:pricing.ts#calculatePrice";
  const recursiveCall: DependencyEdge = {
    from: checkout,
    kind: "CALLS",
    to: checkout,
    evidence: [{ file: "checkout.ts", line: 5, column: 14 }],
  };
  const priceCalls: DependencyEdge = {
    from: checkout,
    kind: "CALLS",
    to: price,
    evidence: [
      { file: "checkout.ts", line: 4, column: 3 },
      { file: "checkout.ts", line: 4, column: 12 },
    ],
  };
  expect(graph.configPath).toBe(configPath);
  expect(graph.nodes.map(({ id }) => id)).toEqual(["file:checkout.ts", "file:pricing.ts", checkout, receipt, price]);
  expect(graph.edges.filter(({ kind }) => kind === "CALLS")).toEqual([recursiveCall, priceCalls]);
  expect(graph.outgoing.get(checkout)).toEqual([recursiveCall, priceCalls]);
  expect(graph.incoming.get(checkout)).toEqual([recursiveCall]);
  expect(graph.incoming.get(price)).toEqual([priceCalls]);
  expect(graph.outgoing.get(receipt)).toEqual([]);
  expect(graph.incoming.get(receipt)).toEqual([]);
});

test("preserves distinct symbol IDs for enum members and file paths with separators", () => {
  using fixture = createTempDirectory("symbol-ids");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({ files: ["schema.ts", "schema.ts#Mode.branch.ts"] }));
  writeFileSync(join(fixture.path, "schema.ts"), 'export enum Mode { "branch.ts#Status.Ready", "branch.ts%23Status.Ready" }');
  writeFileSync(join(fixture.path, "schema.ts#Mode.branch.ts"), "export enum Status { Ready }");

  const { nodes } = buildTypeScriptGraph(configPath);
  expect(nodes.filter(({ kind }) => kind === "enum-member")).toMatchObject([
    { id: "enum-member:schema.ts#Mode.branch.ts%23Status.Ready", file: "schema.ts", name: "Mode.branch.ts#Status.Ready" },
    { id: "enum-member:schema.ts#Mode.branch.ts%2523Status.Ready", file: "schema.ts", name: "Mode.branch.ts%23Status.Ready" },
    { id: "enum-member:schema.ts%23Mode.branch.ts#Status.Ready", file: "schema.ts#Mode.branch.ts", name: "Status.Ready" },
  ]);
});

test("analyzes deeply nested expressions and binding patterns", () => {
  using fixture = createTempDirectory("deep-graph");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["entry.ts"] }');
  writeFileSync(join(fixture.path, "entry.ts"), [
    "type Amount = number;",
    "function seed() { return 1; }",
    `export function total(): Amount { return seed()${" + 1".repeat(8_000)}; }`,
    `export const ${"[".repeat(8_000)}leaf${"]".repeat(8_000)} = [] as any;`,
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.nodes.map(({ id }) => id)).toContain("variable:entry.ts#leaf");
  expect(graph.edges.map(({ from, kind, to }) => [from, kind, to])).toEqual([
    ["function:entry.ts#total", "CALLS", "function:entry.ts#seed"],
    ["function:entry.ts#total", "TYPE_DEPENDS_ON", "type-alias:entry.ts#Amount"],
  ]);
});
