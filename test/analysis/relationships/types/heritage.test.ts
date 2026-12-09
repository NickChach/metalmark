import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { DependencyEdge } from "../../../../src/graph/dependency-graph.ts";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";

test("traces enum members, named bases, and implemented types through aliases", () => {
  using fixture = createTempDirectory("type-relationships");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["use.ts"],
  }));
  writeFileSync(join(fixture.path, "model.ts"), [
    'export enum Mode { Quick, "safe-mode", ["Named"] }',
    "export class Base<T> {}",
    "export interface Contract<T> {}",
    "export interface Extra {}",
    "export type Alias = { id: number };",
  ].join("\n"));
  const source = [
    'import { Base as Parent, Mode as Setting } from "./model";',
    'import * as m from "./model";',
    "interface Derived extends m.Contract<Setting.Quick>, m.Extra {}",
    "class Runner extends Parent<Setting> implements Derived, m.Alias { id = 1; }",
    "class Job extends m.Base<Setting.Quick> { parent!: Parent<string>; }",
    "type ModeOnly = Setting;",
    "type Exact = m.Mode.Quick;",
    'type InlineMode = import("./model").Mode.Quick;',
    "type Computed = m.Mode.Named;",
    'class Wrapped extends (m["Base"])<Setting> {}',
  ];
  writeFileSync(join(fixture.path, "use.ts"), source.join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  const { nodes, edges } = graph;
  const mode = "enum:model.ts#Mode";
  const quick = "enum-member:model.ts#Mode.Quick";
  expect(nodes.filter(({ kind }) => kind === "enum" || kind === "enum-member")).toMatchObject([
    { id: "enum-member:model.ts#Mode.Named", kind: "enum-member", name: "Mode.Named", line: 1, column: 40 },
    { id: quick, kind: "enum-member", name: "Mode.Quick", line: 1, column: 20 },
    { id: "enum-member:model.ts#Mode.safe-mode", kind: "enum-member", name: "Mode.safe-mode", line: 1, column: 27 },
    { id: mode, kind: "enum", name: "Mode", line: 1, column: 13 },
  ]);

  const base = "class:model.ts#Base";
  const derived = "interface:use.ts#Derived";
  const contract = "interface:model.ts#Contract";
  const runner = "class:use.ts#Runner";
  const job = "class:use.ts#Job";
  const edge = (from: string, kind: DependencyEdge["kind"], to: string, line: number, name: string): DependencyEdge => ({
    from,
    kind,
    to,
    evidence: [{ file: "use.ts", line, column: source[line - 1].lastIndexOf(name) + 1 }],
  });
  const implementsDerived = edge(runner, "IMPLEMENTS", derived, 4, "Derived");
  const extendsContract = edge(derived, "EXTENDS", contract, 3, "Contract");
  expect(edges.filter(({ kind }) => kind !== "IMPORTS")).toEqual([
    edge(job, "EXTENDS", base, 5, "Base"),
    edge(job, "TYPE_DEPENDS_ON", base, 5, "Parent"),
    edge(job, "TYPE_DEPENDS_ON", quick, 5, "Quick"),
    edge(job, "TYPE_DEPENDS_ON", mode, 5, "Quick"),
    edge(runner, "EXTENDS", base, 4, "Parent"),
    implementsDerived,
    edge(runner, "IMPLEMENTS", "type-alias:model.ts#Alias", 4, "Alias"),
    edge(runner, "TYPE_DEPENDS_ON", mode, 4, "Setting"),
    edge("class:use.ts#Wrapped", "EXTENDS", base, 10, '"Base"'),
    edge("class:use.ts#Wrapped", "TYPE_DEPENDS_ON", mode, 10, "Setting"),
    {
      from: "enum-member:model.ts#Mode.Named", kind: "READS", to: "enum-member:model.ts#Mode.safe-mode",
      evidence: [{ file: "model.ts", line: 1, column: 40 }],
    },
    {
      from: "enum-member:model.ts#Mode.safe-mode", kind: "READS", to: quick,
      evidence: [{ file: "model.ts", line: 1, column: 27 }],
    },
    extendsContract,
    edge(derived, "EXTENDS", "interface:model.ts#Extra", 3, "Extra"),
    edge(derived, "TYPE_DEPENDS_ON", quick, 3, "Quick"),
    edge(derived, "TYPE_DEPENDS_ON", mode, 3, "Quick"),
    edge("property:use.ts#Job%23parent", "TYPE_DEPENDS_ON", base, 5, "Parent"),
    edge("type-alias:use.ts#Computed", "TYPE_DEPENDS_ON", "enum-member:model.ts#Mode.Named", 9, "Named"),
    edge("type-alias:use.ts#Computed", "TYPE_DEPENDS_ON", mode, 9, "Named"),
    edge("type-alias:use.ts#Exact", "TYPE_DEPENDS_ON", quick, 7, "Quick"),
    edge("type-alias:use.ts#Exact", "TYPE_DEPENDS_ON", mode, 7, "Quick"),
    edge("type-alias:use.ts#InlineMode", "TYPE_DEPENDS_ON", quick, 8, "Quick"),
    edge("type-alias:use.ts#InlineMode", "TYPE_DEPENDS_ON", mode, 8, "Quick"),
    edge("type-alias:use.ts#ModeOnly", "TYPE_DEPENDS_ON", mode, 6, "Setting"),
  ]);
  expect(findDependents(graph, [contract]).dependents.find(({ id }) => id === runner)).toEqual({
    id: runner,
    distance: 2,
    targetId: contract,
    path: [implementsDerived, extendsContract],
  });
});
