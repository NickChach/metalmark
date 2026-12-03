import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../src/analysis/typescript-graph.ts";
import { writeFixtureFiles } from "./fixtures/write-fixture-files.ts";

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
