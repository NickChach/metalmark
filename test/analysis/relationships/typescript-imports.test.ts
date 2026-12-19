import { join } from "node:path";
import { createFileSystemWithLib } from "typescript/fs";
import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph, collectTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { withTypeScriptProject } from "../../../src/project/typescript-project.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

test("tracks package subpaths, local files, and import evidence through file-level impact", () => {
  using fixture = createTempDirectory("imports");
  const configPath = join(fixture.path, "tsconfig.json");
  const page = [
    'import { widget } from "@vendor/ui/react";',
    'import type { Info } from "@vendor/ui";',
    'import { type Info as InlineInfo } from "@vendor/ui";',
    'import { type Info as MixedInfo, widget as mixedWidget } from "@vendor/ui";',
    'import "./globals.css";',
    'import data from "./data.json";',
    'import { local } from "@app/helpers";',
    'import "unresolved-package";',
    'import "node:fs";',
    'export { type Props } from "./helpers";',
  ];
  const files = {
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        jsx: "preserve", module: "esnext", moduleResolution: "bundler", resolveJsonModule: true,
        paths: { "@app/*": ["./*"] },
      },
      files: ["parent.ts", "barrel.ts"],
    }),
    "parent.ts": 'import "./page";',
    "barrel.ts": 'export * from "./page";',
    "page.tsx": page.join("\n"),
    "globals.css": "body {}",
    "data.json": "{}",
    "helpers.ts": "export const local = 1; export interface Props {}",
    "node_modules/@vendor/ui/package.json": '{"name":"@vendor/ui","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/@vendor/ui/index.d.ts": "export interface Info {} export function widget(): void;",
    "node_modules/@vendor/ui/react.d.ts": "export function widget(): void;",
  };
  const fileSystem = createFileSystemWithLib(Object.entries(files).map(([file, source]) => [join(fixture.path, file), source]));
  const graph = withTypeScriptProject(configPath, collectTypeScriptGraph, { fileSystem });

  const importer = "file:page.tsx";
  const vendor = "package:@vendor/ui";
  const evidence = (specifier: string, kind: string, line: number, resolution = "typescript") => ({
    file: "page.tsx", line, column: page[line - 1].indexOf(`"${specifier}"`) + 1,
    import: { specifier, kind, resolution },
  });
  expect(graph.outgoing.get(importer)).toEqual([
    {
      from: importer, kind: "IMPORTS", to: "file:data.json",
      evidence: [evidence("./data.json", "runtime", 6)],
    },
    {
      from: importer, kind: "IMPORTS", to: "file:globals.css",
      evidence: [evidence("./globals.css", "side-effect", 5, "relative-path")],
    },
    {
      from: importer, kind: "IMPORTS", to: "file:helpers.ts",
      evidence: [evidence("@app/helpers", "runtime", 7), evidence("./helpers", "type-only", 10)],
    },
    {
      from: importer, kind: "IMPORTS", to: vendor,
      evidence: [
        evidence("@vendor/ui/react", "runtime", 1),
        evidence("@vendor/ui", "type-only", 2),
        evidence("@vendor/ui", "type-only", 3),
        evidence("@vendor/ui", "runtime", 4),
      ],
    },
    {
      from: importer, kind: "IMPORTS", to: "package:node:fs",
      evidence: [evidence("node:fs", "side-effect", 9, "node-builtin")],
    },
  ]);
  expect(graph.outgoing.get("file:barrel.ts")).toEqual([{
    from: "file:barrel.ts", kind: "IMPORTS", to: importer,
    evidence: [{
      file: "barrel.ts", line: 1, column: 15,
      import: { specifier: "./page", kind: "runtime", resolution: "typescript" },
    }],
  }]);
  expect(graph.nodes.filter(({ kind }) => kind === "package"))
    .toEqual([
      { id: vendor, kind: "package", name: "@vendor/ui" },
      { id: "package:node:fs", kind: "package", name: "node:fs" },
    ]);
  expect(findDependents(graph, [vendor]).dependents.map(({ id, distance, path }) => ({
    id, distance, kinds: path.map(({ kind }) => kind),
  }))).toEqual([
    { id: importer, distance: 1, kinds: ["IMPORTS"] },
    { id: "file:barrel.ts", distance: 2, kinds: ["IMPORTS", "IMPORTS"] },
    { id: "file:parent.ts", distance: 2, kinds: ["IMPORTS", "IMPORTS"] },
  ]);
});

test("tracks Node built-ins across import forms without requiring Node declarations", () => {
  using fixture = createTempDirectory("node-builtin-imports");
  const entry = [
    'import { readFileSync } from "node:fs";',
    'import type { Stats } from "node:fs";',
    'export { readFile } from "node:fs/promises";',
    'const fileSystem = import(("node:fs/promises" as const));',
    'const fs = require("node:fs");',
    'import test = require("node:test");',
    'import "node:missing-metalmark-test-module";',
    'function shadow(require: Function) { return require("node:fs"); }',
  ];
  const file = "entry.cts";
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "nodenext", types: [] },
    files: [file],
  }, { [file]: entry.join("\n") });

  const graph = buildTypeScriptGraph(configPath);
  const importer = `file:${file}`;
  const site = (line: number, specifier: string, kind: string) => ({
    file, line, column: entry[line - 1].indexOf(`"${specifier}"`) + 1,
    import: { specifier, kind, resolution: "node-builtin" },
  });
  expect(graph.nodes.filter(({ kind }) => kind === "package")).toEqual(
    ["node:fs", "node:fs/promises", "node:test"].map(name => ({ id: `package:${name}`, kind: "package", name })),
  );
  expect(graph.edges.filter(({ kind }) => kind === "IMPORTS")).toEqual([
    {
      from: importer, kind: "IMPORTS", to: "package:node:fs",
      evidence: [site(1, "node:fs", "runtime"), site(2, "node:fs", "type-only"), site(5, "node:fs", "require")],
    },
    {
      from: importer, kind: "IMPORTS", to: "package:node:fs/promises",
      evidence: [site(3, "node:fs/promises", "runtime"), site(4, "node:fs/promises", "dynamic")],
    },
    {
      from: importer, kind: "IMPORTS", to: "package:node:test",
      evidence: [site(6, "node:test", "require")],
    },
  ]);
});

test("resolves literal dynamic imports and CommonJS loads in the project snapshot", () => {
  using fixture = createTempDirectory("runtime-imports");
  const files = {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "nodenext", allowJs: true, paths: { "@app/*": ["./lib/*"] } },
      files: ["entry.cts", "entry-js.cjs", "esm.mts"],
    }),
    "entry.cts": [
      'function dynamic() { return import("./lib/module.js"); }',
      'const local = require("@app/module");',
      'function shadow(require: Function) { return require("./wrong"); }',
      'const key = "./computed"; import(key); require(key);',
      'type Shape = typeof import("./type-only");',
      'require("@vendor/pkg/feature");',
    ].join("\n"),
    "entry-js.cjs": 'require("./lib/module");',
    "esm.mts": 'require("./wrong");',
    "lib/module.ts": "export const value = 1;",
    "node_modules/@vendor/pkg/package.json": '{"name":"@vendor/pkg","exports":{"./feature":{"require":"./feature.cjs"}}}',
    "node_modules/@vendor/pkg/feature.d.cts": "export declare const id: number;",
  };
  const fileSystem = createFileSystemWithLib(Object.entries(files).map(([name, source]) => [join(fixture.path, name), source]));
  const graph = withTypeScriptProject(join(fixture.path, "tsconfig.json"), collectTypeScriptGraph, { fileSystem });
  const target = "file:lib/module.ts";
  expect(graph.edges.filter(({ kind }) => kind === "IMPORTS").map(({ from, to, evidence }) => [
    from, to, evidence.map(({ line, import: detail }) => [line, detail?.kind, detail?.resolution]),
  ])).toEqual([
    ["file:entry-js.cjs", target, [[1, "require", "typescript"]]],
    ["file:entry.cts", target, [[1, "dynamic", "typescript"], [2, "require", "typescript"]]],
    ["file:entry.cts", "package:@vendor/pkg", [[6, "require", "typescript"]]],
  ]);
  expect(findDependents(graph, [target]).dependents.map(({ id }) => id)).toEqual(["file:entry-js.cjs", "file:entry.cts"]);
});

test("groups path-mapped external imports with direct imports of the same installed package", () => {
  using fixture = createTempDirectory("external-paths");
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: {
      module: "esnext", moduleResolution: "bundler", types: [],
      paths: {
        "@app/vendor": ["./node_modules/@vendor/package/index.d.ts"],
        "@app/vendor-entry": ["./node_modules/@vendor/package/index"],
      },
    },
    files: ["alias.ts", "direct.ts", "extensionless.ts"],
  }, {
    "alias.ts": 'import { value } from "@app/vendor"; export const total = value;',
    "direct.ts": 'import { value } from "@vendor/package"; export const total = value;',
    "extensionless.ts": 'import { value } from "@app/vendor-entry"; export const total = value;',
    "node_modules/@vendor/package/package.json": '{"name":"@vendor/package","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/@vendor/package/index.d.ts": "export declare const value: number;",
  });
  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const target = "package:@vendor/package";
  expect(graph.nodes.filter(({ kind }) => kind === "package").map(({ id }) => id)).toEqual([target]);
  expect(findDependents(graph, [target], 1, { edgeKinds: new Set(["IMPORTS"]) }).dependents.map(({ id }) => id))
    .toEqual(["file:alias.ts", "file:direct.ts", "file:extensionless.ts"]);
  expect(graph.incoming.get(target)?.map(({ evidence }) => evidence[0]?.import?.specifier))
    .toEqual(["@app/vendor", "@vendor/package", "@app/vendor-entry"]);
});

test("resolves wrapped literal loads using the import and require conditions", () => {
  using fixture = createTempDirectory("wrapped-imports");
  const entry = [
    'export const plain = import("./dep.js");',
    'export const wrapped = import(("@app/dep.js"));',
    'export const asserted = import("@app/dep.js" as const);',
    'export const esm = import(("branch" as const));',
    'export const cjs = require(("branch" as const));',
    'const key = "@app/dep.js"; import(key); require(key as "@app/dep.js");',
    'function shadow(require: Function) { return require(("branch")); }',
  ];
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "nodenext", paths: { "@app/*": ["./*"] }, types: [] },
    files: ["entry.cts"],
  }, {
    "entry.cts": entry.join("\n"),
    "dep.ts": "export const value = 1;",
    "node_modules/branch/package.json": '{"name":"branch","exports":{"import":"./missing.mjs","require":"./actual.cjs"}}',
    "node_modules/branch/actual.d.cts": "export declare const value: number;",
  });

  const graph = buildTypeScriptGraph(configPath);
  const imports = graph.edges.filter(({ kind }) => kind === "IMPORTS");
  const site = (line: number, specifier: string, kind: "dynamic" | "require") => ({
    file: "entry.cts", line, column: entry[line - 1].indexOf(`"${specifier}"`) + 1,
    import: { specifier, kind, resolution: "typescript" },
  });
  expect(imports).toEqual([
    {
      from: "file:entry.cts", kind: "IMPORTS", to: "file:dep.ts",
      evidence: [site(1, "./dep.js", "dynamic"), ...[2, 3].map(line => site(line, "@app/dep.js", "dynamic"))],
    },
    {
      from: "file:entry.cts", kind: "IMPORTS", to: "package:branch",
      evidence: [site(5, "branch", "require")],
    },
  ]);
  expect(findDependents(graph, ["file:dep.ts"]).dependents.map(({ id }) => id)).toEqual(["file:entry.cts"]);
});

test("keeps the runtime package identity for imports resolved through DefinitelyTyped", () => {
  using fixture = createTempDirectory("package-declaration-fallback");
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "esnext", moduleResolution: "bundler", types: [] },
    files: ["entry.ts"],
  }, {
    "entry.ts": 'import { value } from "@vendor/package"; export const total = value;',
    "node_modules/@types/vendor__package/package.json": '{"name":"@types/vendor__package","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/@types/vendor__package/index.d.ts": "export declare const value: number;",
  });
  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.nodes.filter(({ kind }) => kind === "package").map(({ id }) => id)).toEqual(["package:@vendor/package"]);
});

test("tracks runtime and type-only import-equals declarations", () => {
  using fixture = createTempDirectory("import-equals");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { module: "nodenext" }, files: ["entry.mts"] }, {
    "entry.mts": [
      'import config = require("./config.cjs");',
      'import type shape = require("./shape.cjs");',
      "import current = config.current;",
      "export const value: shape.Shape = current;",
    ].join("\n"),
    "config.cts": "export const current = 1;",
    "shape.cts": "export type Shape = number;",
  });

  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(({ kind }) => kind === "IMPORTS")).toEqual([
    {
      from: "file:entry.mts", to: "file:config.cts", kind: "IMPORTS",
      evidence: [{
        file: "entry.mts", line: 1, column: 25,
        import: { specifier: "./config.cjs", kind: "require", resolution: "typescript" },
      }],
    },
    {
      from: "file:entry.mts", to: "file:shape.cts", kind: "IMPORTS",
      evidence: [{
        file: "entry.mts", line: 2, column: 29,
        import: { specifier: "./shape.cjs", kind: "type-only", resolution: "typescript" },
      }],
    },
  ]);
  expect(findDependents(graph, ["file:config.cts"], 1).dependents.map(({ id }) => id)).toEqual(["file:entry.mts"]);
});
