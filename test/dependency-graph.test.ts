import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildDependencyGraph, type DependencyEdge, type DependencyRelationship } from "../src/dependency-graph.ts";
import { findDependents } from "../src/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../src/typescript-graph.ts";

test("builds one typed edge per dependency and preserves call sites, recursion and isolated symbols", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-graph-"));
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
  expect(graph.configPath).toBe(configPath);
  expect(graph.nodes.map(({ id }) => id)).toEqual([checkout, receipt, price]);
  expect(graph.edges).toEqual([
    {
      from: checkout,
      kind: "CALLS",
      to: checkout,
      evidence: [{ file: "checkout.ts", line: 5, column: 14 }],
    },
    {
      from: checkout,
      kind: "CALLS",
      to: price,
      evidence: [
        { file: "checkout.ts", line: 4, column: 3 },
        { file: "checkout.ts", line: 4, column: 12 },
      ],
    },
  ]);
  expect(graph.outgoing.get(checkout)).toEqual(graph.edges);
  expect(graph.incoming.get(checkout)).toEqual([graph.edges[0]]);
  const incomingToPrice = graph.incoming.get(price);
  assert(incomingToPrice, `Expected incoming edges for ${price}`);
  expect(incomingToPrice[0]).toBe(graph.edges[1]);
  expect(graph.outgoing.get(receipt)).toEqual([]);
  expect(graph.incoming.get(receipt)).toEqual([]);
});

test("resolves explicit type references and follows them alongside calls", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-type-dependencies-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }));
  writeFileSync(join(fixture.path, "pricing.ts"), [
    "export interface Rate { cents: number }",
    "export interface Rate { currency?: string }",
    "export class Schedule {}",
    "export default class {}",
  ].join("\n"));
  writeFileSync(join(fixture.path, "barrel.ts"), 'export type { Rate as Price, Schedule } from "./pricing";');
  writeFileSync(join(fixture.path, "checkout.ts"), [
    'import type { Price as Rate, Schedule as LocalSchedule } from "./barrel";',
    'import type * as rates from "./barrel";',
    "type Summary = { primary: Rate; secondary: rates.Price };",
    'type Inline = import("./barrel").Price;',
    "function quote(): Summary {",
    "  const format = (rate: Rate): Summary => ({ primary: rate, secondary: rate });",
    "  return format({ cents: 1 });",
    "}",
    "function checkout() { return quote(); }",
    "function shadow<Rate>(rate: Rate) { return rate; }",
    'function local() { type Rate = string; const text: Rate = ""; return text; }',
    "type Ignored = Array<Missing>;",
    "type Pair = { first: string; second: string };",
    'const { first, second }: Pair = { first: "", second: "" }, extra = 1;',
    "class Receipt { detail!: Summary; }",
    "interface Container { amount: Rate }",
    "type ScheduleInput = LocalSchedule | rates.Schedule;",
    'type Anonymous = import("./pricing").default;',
  ].join("\n"));

  const { edges, incoming } = buildTypeScriptGraph(configPath);
  const rate = "interface:pricing.ts#Rate";
  const checkout = "function:checkout.ts#checkout";
  const quote = "function:checkout.ts#quote";
  const summary = "type-alias:checkout.ts#Summary";
  const pair = "type-alias:checkout.ts#Pair";
  const typeEdge = (from: string, to: string, ...locations: [number, number][]): DependencyEdge => ({
    from,
    to,
    kind: "TYPE_DEPENDS_ON",
    evidence: locations.map(([line, column]) => ({ file: "checkout.ts", line, column })),
  });
  const checkoutCall: DependencyEdge = {
    from: checkout,
    to: quote,
    kind: "CALLS",
    evidence: [{ file: "checkout.ts", line: 9, column: 30 }],
  };
  const quoteUsesRate = typeEdge(quote, rate, [6, 25]);
  expect(edges).toEqual([
    typeEdge("class:checkout.ts#Receipt", summary, [15, 26]),
    checkoutCall,
    quoteUsesRate,
    typeEdge(quote, summary, [5, 19], [6, 32]),
    typeEdge("interface:checkout.ts#Container", rate, [16, 31]),
    typeEdge("type-alias:checkout.ts#Inline", rate, [4, 34]),
    typeEdge("type-alias:checkout.ts#ScheduleInput", "class:pricing.ts#Schedule", [17, 22], [17, 44]),
    typeEdge(summary, rate, [3, 27], [3, 50]),
    typeEdge("variable:checkout.ts#first", pair, [14, 26]),
    typeEdge("variable:checkout.ts#second", pair, [14, 26]),
  ]);
  expect(findDependents(incoming, [rate]).dependents.find(({ id }) => id === checkout)).toEqual({
    id: checkout,
    distance: 2,
    targetId: rate,
    path: [checkoutCall, quoteUsesRate],
  });
});

test.each(["from", "to"])("rejects a relationship with an unknown %s node", endpoint => {
  const symbols = [{ id: "caller" }, { id: "callee" }];
  const relationship: DependencyRelationship = {
    from: "caller",
    kind: "CALLS",
    to: "callee",
    evidence: { file: "app.ts", line: 2, column: 3 },
    [endpoint]: "missing",
  };
  expect(() => buildDependencyGraph(symbols, [relationship])).toThrow("Unknown dependency graph node missing");
});
