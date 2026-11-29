import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inspectTypeScriptProject } from "../src/typescript-project.ts";

test("ingestion honors inherited configuration and lists files reached through imports", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  const files = {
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
  };
  for (const directory of ["src", "lib", "node_modules/example-dep"]) {
    mkdirSync(join(fixture.path, directory), { recursive: true });
  }
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(fixture.path, path), content);
  }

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
  mkdirSync(join(fixture.path, "app"));
  writeFileSync(join(fixture.path, "app/tsconfig.json"), '{ "files": ["app.ts"], "compilerOptions": { "composite": true } }');
  writeFileSync(join(fixture.path, "app/app.ts"), "export const app = true;");
  writeFileSync(join(fixture.path, "tsconfig.json"), '{ "files": [], "references": [{ "path": "./app" }] }');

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

test.each(["missing.ts", "missing"])("ingestion rejects a missing configured file %s", missing => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-project-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({ files: ["present.ts", missing] }));
  writeFileSync(join(fixture.path, "present.ts"), "export function present() {}");

  expect(() => inspectTypeScriptProject(configPath)).toThrow(/(?:TS6053|TS6231).*missing/u);
});
