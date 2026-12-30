import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/reporting.ts";
import { runCli } from "../../fixtures/run-cli.ts";

const root = resolve(import.meta.dirname, "../../..");
const result = runCli(resolve(root, "dist/cli.js"), root, ["graph", "--project", "tsconfig.json"], 120_000);
assert.equal(result.status, 0, result.stderr);
const { nodes, edges }: GraphReport = JSON.parse(result.stdout);
const collectors = "src/analysis/relationships/";

test("Experiments does not import relationship collectors", () => {
  const imports = edges.filter(edge => edge.kind === "IMPORTS" && edge.from.startsWith("file:src/experiments/"));
  assert.ok(imports.length);
  assert.deepEqual(imports.filter(edge => edge.to.startsWith("file:" + collectors)).map(edge => edge.to), []);
});

test("rename and value collectors call the same semantic operations", () => {
  const shared = [];
  for (const operation of ["assignmentPropertyBinding", "readAssignmentProperties"]) {
    const calls = edges.filter(edge => edge.kind === "CALLS" && edge.to.endsWith("#" + operation));
    const targets = (directory: string) => new Set(calls
      .filter(edge => edge.from.startsWith("function:" + directory)).map(edge => edge.to));
    const analysis = targets(collectors + "values/");
    assert.equal(analysis.size, 1, operation);
    assert.deepEqual(targets("src/experiments/transformations/rename/"), analysis, operation);
    shared.push(...analysis);
  }
  for (const id of shared) {
    assert.match(id, /^function:src\/analysis\/(?!relationships\/)/, id);
  }
});

test("value reference collection and binding remain in the collector", () => {
  for (const name of ["collectValueReferences", "bindValueReferences"]) {
    const declarations = nodes.filter(node => node.id.endsWith("#" + name));
    assert.equal(declarations.length, 1, name);
    assert.ok(declarations[0].id.startsWith("function:" + collectors), declarations[0].id);
  }
});
