import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

test("records function references in const and mutable initializers", () => {
  using fixture = createTempDirectory("alias-graph");
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["checkout.ts"],
  }, {
    "pricing.ts": "export function calculatePrice() {}",
    "checkout.ts": [
      'import * as pricing from "./pricing";',
      'const price = pricing["calculatePrice"];',
      "let current = pricing.calculatePrice;",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.edges.filter(({ kind }) => kind === "REFERENCES")).toEqual([{
    from: "variable:checkout.ts#current",
    kind: "REFERENCES",
    to: "function:pricing.ts#calculatePrice",
    evidence: [{ file: "checkout.ts", line: 3, column: 15 }],
  }, {
    from: "variable:checkout.ts#price",
    kind: "REFERENCES",
    to: "function:pricing.ts#calculatePrice",
    evidence: [{ file: "checkout.ts", line: 2, column: 15 }],
  }]);
});

test("traces passing, storing and returning a function through its imported name", () => {
  using fixture = createTempDirectory("function-values");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { module: "nodenext" }, files: ["use.ts"] }, {
    "model.ts": "export function handle() {}",
    "use.ts": [
      'import { handle as action } from "./model";',
      "declare function register(callback: () => void): void;",
      "register(action);",
      "export function configure() {",
      "  register(action);",
      "  let callback; callback = action;",
      "  const handlers = { action, onClick: action };",
      "  (action)();",
      "  return action;",
      "}",
      "function shadowed(action: () => void) { return action; }",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(configPath);
  const target = "function:model.ts#handle";
  expect(graph.incoming.get(target)?.map(({ from, kind, evidence }) => [
    from, kind, evidence.map(({ line, column }) => [line, column]),
  ])).toEqual([
    ["file:use.ts", "REFERENCES", [[3, 10]]],
    ["function:use.ts#configure", "CALLS", [[8, 3]]],
    ["function:use.ts#configure", "REFERENCES", [[5, 12], [6, 28], [7, 22], [7, 39], [9, 10]]],
  ]);
  expect(findDependents(graph, [target], undefined, { edgeKinds: new Set(["REFERENCES"]) }).dependents.map(({ id }) => id))
    .toEqual(["file:use.ts", "function:use.ts#configure"]);
});
