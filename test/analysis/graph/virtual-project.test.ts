import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFileSystemLayer, createFileSystemWithLib } from "typescript/fs";
import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph, collectTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { withTypeScriptProject } from "../../../src/project/typescript-project.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

test("missing configured roots depend on the input policy even with an empty overlay", () => {
  using fixture = createTempDirectory("missing-root-policy");
  const config = writeTypeScriptProject(fixture.path, { files: ["missing.ts"] }, {});
  const fileSystem = createFileSystemLayer([]);
  for (const inputPolicy of ["strict", "allow-empty"] as const) {
    expect(() => withTypeScriptProject(config, collectTypeScriptGraph, { fileSystem, inputPolicy })).toThrow(/TS6053/);
  }
  const diagnostics = withTypeScriptProject(config, context => context.reportMetadata.diagnostics, { inputPolicy: "partial" });
  expect(diagnostics).toContainEqual(expect.objectContaining({ code: "TS6053" }));
});

test("builds a detached graph from an in-memory configured project", () => {
  using fixture = createTempDirectory("memory-graph");
  const configPath = join(fixture.path, "tsconfig.json");
  const sourcePath = join(fixture.path, "entry.ts");

  const fileSystem = createFileSystemWithLib([
    [configPath, JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
      files: ["entry.ts"],
    })],
    [join(fixture.path, "quote.ts"), "export interface Quote { cents: number }"],
    [sourcePath, [
      'import type { Quote } from "./quote";',
      "function price(): Quote { return { cents: 5 }; }",
      "function checkout() { return price(); }",
    ].join("\n")],
  ]);
  const graph = withTypeScriptProject(configPath, collectTypeScriptGraph, { fileSystem });

  expect(graph.configPath).toBe(configPath);
  const quote = "interface:quote.ts#Quote";
  expect(graph.nodes.map(({ id }) => id)).toEqual([
    "file:entry.ts",
    "file:quote.ts",
    "function:entry.ts#checkout",
    "function:entry.ts#price",
    quote,
    "property:quote.ts#Quote%23cents",
  ]);
  expect(findDependents(graph, [quote]).dependents.map(({ id, path }) => ({
    id,
    kinds: path.map(({ kind }) => kind),
  }))).toEqual([
    { id: "function:entry.ts#checkout", kinds: ["TYPE_DEPENDS_ON"] },
    { id: "function:entry.ts#price", kinds: ["TYPE_DEPENDS_ON"] },
  ]);
});

test("returns a partial graph and diagnostics after virtual removal of a configured file", () => {
  using fixture = createTempDirectory("removed-root");
  const quotePath = join(fixture.path, "quote.ts");
  const quoteSource = "export function quote() { return 5; }";
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    files: ["entry.ts", "quote.ts"],
  }, {
    "entry.ts": 'import { quote } from "./quote"; export function checkout() { return quote(); }',
    "quote.ts": quoteSource,
  });

  const fileSystem = createFileSystemLayer([], { removedPaths: [quotePath] });
  const baseline = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  const { graph, diagnostics } = withTypeScriptProject(configPath, context => ({
    graph: collectTypeScriptGraph(context), diagnostics: context.reportMetadata.diagnostics,
  }), { fileSystem, inputPolicy: "partial" });

  const quoteId = "function:quote.ts#quote";
  const checkoutId = "function:entry.ts#checkout";
  expect(baseline.diagnostics).toBeUndefined();
  expect(baseline.edges).toContainEqual(expect.objectContaining({ from: checkoutId, kind: "CALLS", to: quoteId }));
  expect(graph.nodes.map(({ id }) => id)).toContain(checkoutId);
  expect(graph.nodes.map(({ id }) => id)).not.toContain(quoteId);
  expect(graph.edges.some(({ to }) => to === quoteId)).toBe(false);
  expect(diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "TS6053", severity: "error", message: expect.stringContaining("quote.ts") }),
    expect.objectContaining({ code: "TS2307", severity: "error", file: "entry.ts", line: 1 }),
  ]));
  expect(readFileSync(quotePath, "utf8")).toBe(quoteSource);
});

test.each([
  { config: { files: ["entry"] }, code: "TS6231" },
  { config: { include: ["*.ts"] }, code: "TS18003" },
])("returns $code and an empty graph after virtual removal of the last source", ({ config, code }) => {
  using fixture = createTempDirectory("removed-root");
  const configPath = join(fixture.path, "tsconfig.json");
  const sourcePath = join(fixture.path, "entry.ts");
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(sourcePath, "export const entry = 1;");

  const fileSystem = createFileSystemLayer([], { removedPaths: [sourcePath] });
  const { graph, diagnostics } = withTypeScriptProject(configPath, context => ({
    graph: collectTypeScriptGraph(context, { includeDeclarationTexts: true }),
    diagnostics: context.reportMetadata.diagnostics,
  }), { fileSystem, inputPolicy: "partial" });

  expect(graph.declarationTexts.size).toBe(0);
  expect(graph.nodes).toEqual([]);
  expect(graph.edges).toEqual([]);
  expect(diagnostics).toEqual([expect.objectContaining({ code, severity: "error" })]);
});
