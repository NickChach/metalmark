import { basename } from "node:path";
import { withTypeScriptProject } from "../../src/project/typescript-project.ts";
import { applySourceEdits } from "../../src/experiments/transformations/engine/source-edits.ts";
import { planCoordinatedMove } from "../../src/experiments/transformations/move/coordinated-move.ts";
import { findFunction, findProjectSource } from "../../src/experiments/transformations/transformation-targets.ts";
import { expect, test } from "vitest";
import { moveTypeScriptFunction } from "../../src/experiments/transformations/move/move-function.ts";
import { renameTypeScriptFunction } from "../../src/experiments/transformations/rename/rename-function.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";
import { experimentCompilerOptions as compilerOptions } from "./project-config.ts";

test("coordinated rename follows literal union keys without changing unrelated indexed types", () => {
  using fixture = createTempDirectory("rename-index");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    "user.ts": "export function getUser() {} export function other() {}",
    "app.ts": [
      'import * as users from "./user";',
      "type Lookup = (typeof users)[(('getUser') | 'other')];",
      "type Unrelated = { getUser: string; other: number }['getUser' | 'other'];",
    ].join("\n"),
  });
  const result = renameTypeScriptFunction(config, "function:user.ts#getUser", "readUser", "coordinated");
  expect(result.introducedDiagnostics).toEqual([]);
  expect(result.resolvedDiagnostics).toEqual([]);
});

test("cross-directory moves allow local require and require.resolve bindings", () => {
  using fixture = createTempDirectory("move-shadow");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    "app.ts": [
      "export function read(require: { (id: string): string; resolve(id: string): string }) {",
      "  return require(require.resolve('./value'));",
      "}",
    ].join("\n"),
    "sub/out.ts": "export {};",
  });
  const result = moveTypeScriptFunction(config, "function:app.ts#read", "sub/out.ts", "coordinated");
  expect(result.introducedDiagnostics).toEqual([]);
  expect(result.graphDelta.addedNodeIds).toContain("function:sub/out.ts#read");
});

test("cross-directory moves still reject ambient require declared in a source module", () => {
  using fixture = createTempDirectory("move-ambient");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    "app.ts": "declare function require(id: string): string; export function read() { return require('./value'); }",
    "sub/out.ts": "export {};",
  });
  expect(() => moveTypeScriptFunction(config, "function:app.ts#read", "sub/out.ts", "coordinated"))
    .toThrow(/cannot relocate imports/u);
});

test("coordinated moves keep origin evaluation before runtime links and omit it for erased links", () => {
  using fixture = createTempDirectory("move-initialization");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    "model.ts": "export class Model {}",
    "options.ts": "export interface Options {}",
    "user.ts": [
      "import { Model } from './model';",
      "import type { Options } from './options';",
      "initialize(); declare function initialize(): void;",
      "export function getUser(options?: Options) { return new Model(); }",
    ].join("\n"),
    "destination.ts": "export {};",
    "app.ts": "import { getUser } from './user'; getUser();",
    "barrel.ts": "export { getUser } from './user';",
    "types.ts": "import type { getUser } from './user'; type User = typeof getUser;",
    "implicit.ts": "import { getUser } from './user'; type User = typeof getUser;",
  });
  const result = withTypeScriptProject(config, context => {
    const { source, node } = findFunction(context, "function:user.ts#getUser");
    const destination = findProjectSource(context, "destination.ts")!;
    const { edits } = planCoordinatedMove(context, source, destination, node, "getUser");
    const files = applySourceEdits(edits, path => path);
    return Object.fromEntries([...files].map(([path, file]) => [basename(path), file.content]));
  });
  // This plan rewrites dependencies and consumers before the function itself is relocated.
  expect(result).toEqual({
    "user.ts": [
      "import './model';",
      "",
      "initialize(); declare function initialize(): void;",
      "export function getUser(options?: Options) { return new Model(); }",
    ].join("\n"),
    "app.ts": `import './user';\nimport { getUser } from "./destination"; getUser();`,
    "barrel.ts": `import './user';\nexport { getUser } from "./destination";`,
    "types.ts": 'import type { getUser } from "./destination"; type User = typeof getUser;',
    "implicit.ts": 'import { getUser } from "./destination"; type User = typeof getUser;',
  });
});
