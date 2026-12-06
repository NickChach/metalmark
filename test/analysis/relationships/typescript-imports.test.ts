import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileSystemWithLib } from "typescript/fs";
import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph, collectTypeScriptGraph } from "../../../src/analysis/typescript-graph.ts";
import { withTypeScriptProject } from "../../../src/project/typescript-project.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

test("tracks package subpaths, local files, and import evidence through file-level impact", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-imports-"));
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
  const graph = withTypeScriptProject(configPath, collectTypeScriptGraph, fileSystem);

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
  ]);
  expect(graph.outgoing.get("file:barrel.ts")).toEqual([{
    from: "file:barrel.ts", kind: "IMPORTS", to: importer,
    evidence: [{
      file: "barrel.ts", line: 1, column: 15,
      import: { specifier: "./page", kind: "runtime", resolution: "typescript" },
    }],
  }]);
  expect(graph.nodes.filter(({ kind }) => kind === "package"))
    .toEqual([{ id: vendor, kind: "package", name: "@vendor/ui" }]);
  expect(findDependents(graph, [vendor]).dependents.map(({ id, distance, path }) => ({
    id, distance, kinds: path.map(({ kind }) => kind),
  }))).toEqual([
    { id: importer, distance: 1, kinds: ["IMPORTS"] },
    { id: "file:barrel.ts", distance: 2, kinds: ["IMPORTS", "IMPORTS"] },
    { id: "file:parent.ts", distance: 2, kinds: ["IMPORTS", "IMPORTS"] },
  ]);
});

test("resolves literal dynamic imports and CommonJS loads in the project snapshot", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-runtime-imports-"));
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
  const graph = withTypeScriptProject(join(fixture.path, "tsconfig.json"), collectTypeScriptGraph, fileSystem);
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
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-external-paths-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "esnext", moduleResolution: "bundler", types: [],
        paths: { "@app/vendor": ["./node_modules/@vendor/package/index.d.ts"] },
      },
      files: ["alias.ts", "direct.ts"],
    }),
    "alias.ts": 'import { value } from "@app/vendor"; export const total = value;',
    "direct.ts": 'import { value } from "@vendor/package"; export const total = value;',
    "node_modules/@vendor/package/package.json": '{"name":"@vendor/package","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/@vendor/package/index.d.ts": "export declare const value: number;",
  });
  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"), { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const target = "package:@vendor/package";
  expect(graph.nodes.filter(({ kind }) => kind === "package").map(({ id }) => id)).toEqual([target]);
  expect(findDependents(graph, [target], 1, { edgeKinds: new Set(["IMPORTS"]) }).dependents.map(({ id }) => id))
    .toEqual(["file:alias.ts", "file:direct.ts"]);
  expect(graph.incoming.get(target)?.map(({ evidence }) => evidence[0]?.import?.specifier))
    .toEqual(["@app/vendor", "@vendor/package"]);
});

test("tracks runtime and type-only import-equals declarations", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-import-equals-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "nodenext" }, files: ["entry.mts"] }),
    "entry.mts": [
      'import config = require("./config.cjs");',
      'import type shape = require("./shape.cjs");',
      "import current = config.current;",
      "export const value: shape.Shape = current;",
    ].join("\n"),
    "config.cts": "export const current = 1;",
    "shape.cts": "export type Shape = number;",
  });

  const graph = buildTypeScriptGraph(join(fixture.path, "tsconfig.json"), { includeDiagnostics: true });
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
