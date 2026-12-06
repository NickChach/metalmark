import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../src/analysis/typescript-graph.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

test("traces direct calls in Vitest callbacks to test files through impact", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-tests-"));
  const testPath = "test/cart.test.ts";
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: [testPath, "test/unrelated.test.ts"],
    }),
    "node_modules/vitest/package.json": '{ "name": "vitest", "types": "./index.d.ts" }',
    "node_modules/vitest/index.d.ts": [
      "type Callback = () => void | Promise<void>;",
      "interface Register {",
      "  (name: string, callback: Callback): void;",
      "  (name: string, options: { timeout: number }, callback: Callback): void;",
      "  only: Register;",
      "  skip: Register;",
      "}",
      "export declare const test: Register, it: Register, describe: Register;",
      "export declare function expect(value: unknown): void;",
    ].join("\n"),
    "cart.ts": [
      "export function total() { return 1; }",
      "export function unused() {}",
      "export class Cart { add() {} }",
    ].join("\n"),
    "barrel.ts": 'export { total as calculateTotal, unused, Cart } from "./cart";',
    [testPath]: [
      'import { test as check } from "vitest";',
      'import * as runner from "vitest";',
      'import { calculateTotal as total, unused, Cart } from "../barrel";',
      "unused();",
      'runner.describe("cart", () => {',
      '  check("totals", () => {',
      "    runner.expect(total()); total();",
      "    const uncalled = () => unused();",
      "    new Cart().add();",
      "  });",
      '  runner.it.only("async totals", { timeout: 1000 }, async () => {',
      "    total();",
      "  });",
      '  check.skip("skipped", () => unused());',
      "  {",
      "    const check = (_title: string, _run: () => void) => {};",
      '    check("shadowed", () => unused());',
      "  }",
      "});",
      'runner.describe.skip("skipped suite", () => check("nested", () => unused()));',
    ].join("\n"),
    "test/unrelated.test.ts": [
      'import { unused } from "../cart";',
      "function test(_title: string, _run: () => void) {}",
      'test("local helper", () => unused());',
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"));
  const testFile = `file:${testPath}`;
  const target = "function:cart.ts#total";
  const testsTotal = {
    from: testFile,
    kind: "TESTS",
    to: target,
    evidence: [
      { file: testPath, line: 7, column: 19 },
      { file: testPath, line: 7, column: 29 },
      { file: testPath, line: 12, column: 5 },
    ],
  };
  expect(graph.edges.filter(({ kind }) => kind === "TESTS")).toEqual([
    {
      from: testFile,
      kind: "TESTS",
      to: "class:cart.ts#Cart",
      evidence: [{ file: testPath, line: 9, column: 5 }],
    },
    testsTotal,
    {
      from: testFile,
      kind: "TESTS",
      to: "method:cart.ts#Cart%23add",
      evidence: [{ file: testPath, line: 9, column: 5 }],
    },
  ]);
  expect(findDependents(graph, [target], undefined, { edgeKinds: new Set(["TESTS"]) })).toEqual({
    targetIds: [target],
    dependents: [{ id: testFile, targetId: target, distance: 1, path: [testsTotal] }],
  });
});
