import { mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inspectTypeScriptProject } from "../../src/project/typescript-project.ts";
import { buildTypeScriptGraph } from "../../src/analysis/typescript-graph.ts";
import { findDependents } from "../../src/graph/dependency-traversal.ts";
import { singleFileProject } from "../fixtures/single-file-project.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

test("ingestion honors inherited configuration and lists files reached through imports", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{ "extends": "./base.json" }',
    "base.json": `{
      // Project configuration accepts comments and trailing commas.
      "compilerOptions": {
        "jsx": "preserve",
        "module": "esnext",
        "moduleResolution": "bundler",
        "paths": { "@model": ["./lib/model.ts"] },
      },
      "include": ["src/**/*"],
      "exclude": ["src/ignored.ts"],
    }`,
    "src/main.tsx": 'import type { Model } from "@model";\nimport type { External } from "example-dep";\nexport type Result = Model & External;',
    "src/globals.d.ts": "declare const projectName: string;",
    "src/ignored.ts": "export const ignored = true;",
    "lib/model.ts": "export interface Model { id: string }",
    "node_modules/example-dep/index.d.ts": "export interface External { name: string }",
  });

  const configPath = join(fixture.path, "tsconfig.json");

  expect(inspectTypeScriptProject(configPath)).toEqual({
    configPath,
    configFiles: ["base.json", "tsconfig.json"],
    rootFiles: ["src/globals.d.ts", "src/main.tsx"],
    sourceFiles: ["lib/model.ts", "src/globals.d.ts", "src/main.tsx"],
    projectReferences: [],
  });
});

test("ingestion reports direct project references in a solution config", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{ "files": [], "references": [{ "path": "./app" }] }',
    "app/tsconfig.json": '{ "files": ["app.ts"], "compilerOptions": { "composite": true } }',
    "app/app.ts": "export const app = true;",
  });

  expect(inspectTypeScriptProject(join(fixture.path, "tsconfig.json"))).toMatchObject({
    rootFiles: [],
    sourceFiles: [],
    projectReferences: ["app"],
  });
});

test.each([false, true])("tracks each compiler path to a directory symlink target with preserveSymlinks=%s", preserveSymlinks => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-symlink-paths-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler", preserveSymlinks },
      files: ["entry.ts"],
    }),
    "real/value.ts": "export const value = 1;",
    "entry.ts": [
      'import { value as direct } from "./real/value";',
      'import { value as linked } from "./link/value";',
      "export const a = direct;",
      "export const b = linked;",
    ].join("\n"),
  });
  symlinkSync(join(fixture.path, "real"), join(fixture.path, "link"), "junction");

  expect(inspectTypeScriptProject(configPath).sourceFiles).toEqual(["entry.ts", "link/value.ts", "real/value.ts"]);
  const graph = buildTypeScriptGraph(configPath);
  const direct = "variable:real/value.ts#value";
  const linked = "variable:link/value.ts#value";
  const { dependents } = findDependents(graph, [linked, direct], 1, { edgeKinds: new Set(["READS"]), includePaths: false });
  expect(new Map(dependents.map(({ id, targetId, distance }) => [id, { targetId, distance }]))).toEqual(new Map([
    ["variable:entry.ts#a", { targetId: direct, distance: 1 }],
    ["variable:entry.ts#b", { targetId: linked, distance: 1 }],
  ]));
});

test("ingestion reports TypeScript diagnostics for invalid configuration", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "compilerOptions":');

  expect(() => inspectTypeScriptProject(configPath)).toThrow("error TS1109");
});

test("ingestion lists each overlapping compiler diagnostic once", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { allowJs: true }, files: ["first.js", "second.js"] }),
    "first.js": "module.exports = 1;",
    "second.js": "module.exports = 2;",
  });

  const { diagnostics } = inspectTypeScriptProject(join(fixture.path, "tsconfig.json"));
  expect(diagnostics).toEqual([
    { code: "TS5055", severity: "error", message: expect.stringContaining("first.js") },
    { code: "TS5055", severity: "error", message: expect.stringContaining("second.js") },
  ]);
});

test.each([{ declaration: true }, { composite: true }])("ingestion reports declaration diagnostics with %j", options => {
  using fixture = singleFileProject("entry.ts", [
    "export const Service = class { private token = 1; read() { return this.token; } };",
  ], options);

  expect(inspectTypeScriptProject(fixture.configPath).diagnostics).toEqual([
    expect.objectContaining({ code: "TS4094", severity: "error", file: "entry.ts", line: 1 }),
  ]);
});

test.each(["missing.ts", "missing"])("ingestion rejects a missing configured file %s", missing => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({ files: ["present.ts", missing] }));
  writeFileSync(join(fixture.path, "present.ts"), "export function present() {}");

  expect(() => inspectTypeScriptProject(configPath)).toThrow(/(?:TS6053|TS6231).*missing/u);
});
