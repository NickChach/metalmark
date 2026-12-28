import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";
import type { ImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";

test("impact finds all 18 IPC unwrap calls in returned methods and node:test callbacks", () => {
  using fixture = createTempDirectory("ipc-impact");
  const methods = [
    "getState", "appInfo", "licenses", "chromiumNotices", "checkLibrary",
    "chooseFolder", "selectLibrary", "renameLibrary", "removeLibrary", "index",
    "search", "page", "openPDF", "cancel", "restart",
  ];
  const desktopPath = "src/desktop-api.ts";
  const testPath = "tests/ipc-result.test.ts";
  writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, target: "ES2022", module: "Node16", types: [] },
    files: ["ambient.d.ts", "src/App.ts", testPath],
  }, {
    "ambient.d.ts": [
      'declare module "node:test" {',
      "  export function test(name: string, callback: () => void): void;",
      "  export function test(name: string, options: { timeout: number }, callback: () => void): void;",
      "}",
      'declare module "node:assert/strict" {',
      "  export function throws(callback: () => unknown): void;",
      "  export function equal(actual: unknown, expected: unknown): void;",
      "}",
    ].join("\n"),
    "electron/ipc-result.ts": "export function unwrapResult<T>(result: T): T { return result; }",
    [desktopPath]: [
      'import { unwrapResult } from "../electron/ipc-result";',
      "export function desktopAPI(request: () => Promise<number>) {",
      "  const unrelated = { run: () => unwrapResult(0) };",
      "  return {",
      ...methods.map(method => `    ${method}: async () => unwrapResult(await request()),`),
      "  };",
      "}",
    ].join("\n"),
    "src/App.ts": [
      'import { desktopAPI } from "./desktop-api";',
      "export function App() { return desktopAPI(async () => 42); }",
    ].join("\n"),
    [testPath]: [
      'import * as assert from "node:assert/strict";',
      'import { test as check } from "node:test";',
      'import { unwrapResult } from "../electron/ipc-result";',
      'check("unwraps IPC replies", { timeout: 1000 }, () => {',
      "  assert.throws(() => unwrapResult(0));",
      "  assert.equal(unwrapResult(42), 42);",
      "  assert.equal(unwrapResult(undefined), undefined);",
      "  const unused = () => unwrapResult(1);",
      "});",
      "{",
      "  const check = (_name: string, _callback: () => void) => {};",
      '  check("shadowed registration", () => unwrapResult(2));',
      "}",
    ].join("\n"),
  });

  const targetId = "function:electron/ipc-result.ts#unwrapResult";
  const desktopId = `function:${desktopPath}#desktopAPI`;
  const testId = `file:${testPath}`;
  const appId = "function:src/App.ts#App";
  const desktopEdge = {
    from: desktopId, kind: "CALLS", to: targetId,
    evidence: methods.map((method, index) => ({ file: desktopPath, line: 5 + index, column: 19 + method.length })),
  };
  const testsEdge = {
    from: testId, kind: "TESTS", to: targetId,
    evidence: [
      { file: testPath, line: 5, column: 23 },
      { file: testPath, line: 6, column: 16 },
      { file: testPath, line: 7, column: 16 },
    ],
  };
  const report = runProjectCommand<ImpactReport>(fixture.path, "impact", ["--symbol", targetId]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.dependents).toEqual([
    { id: testId, distance: 1, targetId, path: [{
      ...testsEdge, kind: "CALLS", parallelEdges: [testsEdge],
      evidence: [...testsEdge.evidence, { file: testPath, line: 8, column: 24 }, { file: testPath, line: 12, column: 40 }],
    }] },
    { id: desktopId, distance: 1, targetId, path: [desktopEdge] },
    ...[
      ...methods.map((method, index) => ({
        id: `property:${desktopPath}#desktopAPI::<return>.${method}`, ...desktopEdge.evidence[index],
      })).sort((a, b) => a.id.localeCompare(b.id)),
      { id: `property:${desktopPath}#desktopAPI::unrelated.run`, file: desktopPath, line: 3, column: 34 },
      { id: `variable:${testPath}#<file>::unused`, file: testPath, line: 8, column: 24 },
    ].map(({ id, ...site }) => ({ id, distance: 1, targetId, path: [
      { from: id, kind: "CALLS", to: targetId, evidence: [site] },
    ] })),
    {
      id: appId, distance: 2, targetId,
      path: [
        { from: appId, kind: "CALLS", to: desktopId, evidence: [{ file: "src/App.ts", line: 2, column: 32 }] },
        desktopEdge,
      ],
    },
  ]);
});
