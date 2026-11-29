import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildDependencyGraph, type DependencyRelationship } from "../src/dependency-graph.ts";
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
