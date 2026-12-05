import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inspectTypeScriptProject } from "../src/project/typescript-project.ts";
import { singleFileProject } from "./fixtures/single-file-project.ts";
import { writeFixtureFiles } from "./fixtures/write-fixture-files.ts";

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
