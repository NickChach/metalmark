import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { DependencyEdge } from "../../../../src/graph/dependency-graph.ts";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";

test("resolves explicit type references and follows them alongside calls", () => {
  using fixture = createTempDirectory("type-dependencies");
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

  const graph = buildTypeScriptGraph(configPath);
  const { edges } = graph;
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
  expect(edges.filter(({ kind }) => kind !== "IMPORTS")).toEqual([
    typeEdge("class:checkout.ts#Receipt", summary, [15, 26]),
    checkoutCall,
    typeEdge(checkout, summary, [9, 10]),
    ...["CALLS", "READS"].map(kind => ({
      from: quote, kind, to: "variable:checkout.ts#quote::format", evidence: [{ file: "checkout.ts", line: 7, column: 10 }],
    })),
    quoteUsesRate,
    typeEdge(quote, summary, [5, 19], [6, 32]),
    typeEdge("interface:checkout.ts#Container", rate, [16, 31]),
    typeEdge("property:checkout.ts#Container%23amount", rate, [16, 31]),
    typeEdge("property:checkout.ts#Receipt%23detail", summary, [15, 26]),
    typeEdge("property:checkout.ts#Summary%23primary", rate, [3, 27]),
    typeEdge("property:checkout.ts#Summary%23secondary", rate, [3, 50]),
    typeEdge("type-alias:checkout.ts#Anonymous", "class:pricing.ts#default", [18, 38]),
    typeEdge("type-alias:checkout.ts#Inline", rate, [4, 34]),
    typeEdge("type-alias:checkout.ts#ScheduleInput", "class:pricing.ts#Schedule", [17, 22], [17, 44]),
    typeEdge(summary, rate, [3, 27], [3, 50]),
    {
      from: "variable:checkout.ts#first",
      kind: "READS",
      to: "property:checkout.ts#Pair%23first",
      evidence: [{ file: "checkout.ts", line: 14, column: 9 }],
    },
    typeEdge("variable:checkout.ts#first", pair, [14, 26]),
    typeEdge("variable:checkout.ts#quote::format", rate, [6, 9], [6, 25]),
    typeEdge("variable:checkout.ts#quote::format", summary, [6, 9], [6, 32]),
    {
      from: "variable:checkout.ts#second",
      kind: "READS",
      to: "property:checkout.ts#Pair%23second",
      evidence: [{ file: "checkout.ts", line: 14, column: 16 }],
    },
    typeEdge("variable:checkout.ts#second", pair, [14, 26]),
  ]);
  expect(findDependents(graph, [rate]).dependents.find(({ id }) => id === checkout)).toEqual({
    id: checkout,
    distance: 2,
    targetId: rate,
    path: [checkoutCall, quoteUsesRate],
  });
});

test("tracks dependencies from type queries and asserted named bases", () => {
  using fixture = createTempDirectory("type-queries");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["entry.ts"],
  }));
  writeFileSync(join(fixture.path, "model.ts"), "export class Base {} export enum Mode { Fast, Slow }");
  writeFileSync(join(fixture.path, "entry.ts"), [
    'import { Base, Mode } from "./model";',
    'import * as model from "./model";',
    "export type ModeKeys = keyof typeof Mode;",
    "export type Member = typeof model.Mode.Fast;",
    "export type Constructor = typeof Base;",
    'export type Imported = typeof import("./model").Base;',
    "export class Child extends Base! {}",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const uses = (id: string) => findDependents(graph, [id]).dependents.map(({ id, path }) => [id, path[0].kind]);
  expect(uses("class:model.ts#Base")).toEqual([
    ["class:entry.ts#Child", "EXTENDS"],
    ["type-alias:entry.ts#Constructor", "TYPE_DEPENDS_ON"],
    ["type-alias:entry.ts#Imported", "TYPE_DEPENDS_ON"],
  ]);
  expect(uses("enum:model.ts#Mode")).toEqual([
    ["type-alias:entry.ts#Member", "TYPE_DEPENDS_ON"],
    ["type-alias:entry.ts#ModeKeys", "TYPE_DEPENDS_ON"],
  ]);
  expect(uses("enum-member:model.ts#Mode.Fast")).toEqual([
    ["enum-member:model.ts#Mode.Slow", "READS"],
    ["type-alias:entry.ts#Member", "TYPE_DEPENDS_ON"],
  ]);
});
