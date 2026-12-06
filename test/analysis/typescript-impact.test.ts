import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../src/analysis/typescript-graph.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

test("finds callers through const function aliases and preserves parallel read evidence", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-alias-impact-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: ["checkout.ts"],
    }),
    "pricing.ts": "export function calculatePrice() {}",
    "checkout.ts": [
      'import * as pricing from "./pricing";',
      'const price = pricing["calculatePrice"];',
      "export function checkout() { price(); }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  const checkout = "function:checkout.ts#checkout";
  const price = "variable:checkout.ts#price";
  const calculatePrice = "function:pricing.ts#calculatePrice";
  const callSite = { file: "checkout.ts", line: 3, column: 30 };
  expect(findDependents(graph, [calculatePrice]).dependents.find(({ id }) => id === checkout)).toEqual({
    id: checkout,
    targetId: calculatePrice,
    distance: 2,
    path: [{
      from: checkout, kind: "CALLS", to: price,
      evidence: [callSite],
      parallelEdges: [{ from: checkout, kind: "READS", to: price, evidence: [callSite] }],
    }, {
      from: price, kind: "REFERENCES", to: calculatePrice,
      evidence: [{ file: "checkout.ts", line: 2, column: 15 }],
    }],
  });
});

test("finds transitive dependents through instance methods and super calls", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-method-impact-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: ["checkout.ts"],
    }),
    "service.ts": [
      "export function helper() {}",
      "export class Service {",
      "  run() { helper(); }",
      '  ["named"]() { this["run"](); }',
      "}",
      "export class Child extends Service {",
      "  override run() { super.run(); }",
      "}",
    ].join("\n"),
    "checkout.ts": [
      'import { Child, Service } from "./service";',
      "export function checkout(service: Service) { service.run(); }",
      "export function checkChild(child: Child) { child.run(); }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  const { dependents } = findDependents(graph, ["function:service.ts#helper"]);
  expect(dependents.map(({ id, distance }) => [id, distance])).toEqual([
    ["method:service.ts#Service%23run", 1],
    ["function:checkout.ts#checkout", 2],
    ["method:service.ts#Child%23run", 2],
    ["method:service.ts#Service%23named", 2],
    ["function:checkout.ts#checkChild", 3],
  ]);
});

test("traces transitive impact through reads and type dependencies", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-transitive-impact-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"compilerOptions":{"strict":true},"files":["app.ts"]}',
    "model.ts": [
      "export const defaultRate = 2;",
      "export function price(n: number): number { return n; }",
    ].join("\n"),
    "app.ts": [
      'import { defaultRate, price as quote } from "./model";',
      "export interface Payload { text: string }",
      "export class Service { static process(payload: Payload): string { return payload.text; } }",
      'export function invoke() { return Service.process({ text: "ok" }); }',
      "export class Tax { static rate = defaultRate; }",
      "export function charge(): number { return Tax.rate; }",
      "type PriceInput = Parameters<typeof quote>[0];",
      "export function usePriceInput(n: PriceInput): number { return n; }",
      'type InlinePriceInput = Parameters<typeof import("./model").price>[0];',
      "export function useInlinePriceInput(n: InlinePriceInput): number { return n; }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"), {
    includeDiagnostics: true,
    includeInferredTypes: false,
    includeParameterSignatures: false,
  });
  expect(graph.diagnostics).toBeUndefined();

  const cases = [
    {
      target: "interface:app.ts#Payload",
      through: "class:app.ts#Service",
      consumer: "function:app.ts#invoke",
      firstHop: { kind: "READS", line: 4 },
      secondHop: { kind: "TYPE_DEPENDS_ON", line: 3 },
    },
    {
      target: "variable:model.ts#defaultRate",
      through: "class:app.ts#Tax",
      consumer: "function:app.ts#charge",
      firstHop: { kind: "READS", line: 6 },
      secondHop: { kind: "READS", line: 5 },
    },
    {
      target: "function:model.ts#price",
      through: "type-alias:app.ts#PriceInput",
      consumer: "function:app.ts#usePriceInput",
      firstHop: { kind: "TYPE_DEPENDS_ON", line: 8 },
      secondHop: { kind: "TYPE_DEPENDS_ON", line: 7 },
    },
    {
      target: "function:model.ts#price",
      through: "type-alias:app.ts#InlinePriceInput",
      consumer: "function:app.ts#useInlinePriceInput",
      firstHop: { kind: "TYPE_DEPENDS_ON", line: 10 },
      secondHop: { kind: "TYPE_DEPENDS_ON", line: 9 },
    },
  ];
  for (const { target, through, consumer, firstHop, secondHop } of cases) {
    const { dependents } = findDependents(graph, [target]);
    expect(dependents.find(({ id }) => id === consumer), `${target} to ${consumer}`).toMatchObject({
      id: consumer,
      targetId: target,
      distance: 2,
      path: [
        { from: consumer, to: through, kind: firstHop.kind, evidence: [{ file: "app.ts", line: firstHop.line }] },
        { from: through, to: target, kind: secondHop.kind, evidence: [{ file: "app.ts", line: secondHop.line }] },
      ],
    });
  }
});
