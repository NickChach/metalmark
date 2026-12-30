import { join } from "node:path";
import { createFileSystemWithLib } from "typescript/fs";
import { expect, test } from "vitest";
import { graphReport } from "../../fixtures/analysis-reports.ts";
import { buildTypeScriptGraph, collectTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { renameTypeScriptFunction } from "../../../src/experiments/transformations/rename/rename-function.ts";
import { createTypeScriptExperimentSession } from "../../../src/experiments/typescript-experiments.ts";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { withTypeScriptProject } from "../../../src/project/typescript-project.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

const compilerOptions = { module: "esnext", moduleResolution: "bundler", jsx: "preserve", paths: { "@/*": ["./*"] } };

test("projects selected and competing call signatures back to their authored MDX declarations", () => {
  using dir = createTempDirectory("mdx-signatures");
  const config = writeTypeScriptProject(dir.path, { compilerOptions }, {
    "main.ts": "export {};",
    "guide.mdx": [
      "# Example", "",
      "export function left() {}", "",
      "export function right() {}", "",
      "export function invoke(callback = left) { callback(); }", "",
      "export function choose(flag) { const call = flag ? left : right; call(); }",
    ].join("\r\n"),
  });
  const result = graphReport(config, true);
  const sites = result.unresolved?.flatMap(site => site.kind === "CALLS" ? [site] : []) ?? [];
  expect(sites.map(s => [s.file, s.line, s.destination])).toEqual([
    ["guide.mdx", 7, "dynamic"], ["guide.mdx", 9, "dynamic"],
  ]);
  const alternatives = result.callImplementations?.find(s => s.line === 9);
  expect(alternatives?.file).toBe("guide.mdx");
  expect(alternatives?.candidates.map(c => [c.id, c.file, c.line])).toEqual([
    ["function:guide.mdx#left", "guide.mdx", 3], ["function:guide.mdx#right", "guide.mdx", 5],
  ]);
  const declaration = (name: string, line: number) => ({
    origin: "project-local", file: "guide.mdx", kind: "FunctionDeclaration", name, line, column: 1,
  });
  expect(sites[0].evidence?.signature).toEqual(declaration("left", 3));
  expect(sites[1].evidence?.signatureCandidates).toEqual([declaration("left", 3), declaration("right", 5)]);
});

test("analyzes MDX imports, renders, calls, and values with original source evidence", () => {
  using fixture = createTempDirectory("mdx-graph");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: { ...compilerOptions, outDir: "build" } }, {
    "page.tsx": 'import Guide from "@/content/guide.mdx"; export const Page = () => <Guide />;',
    "Card.tsx": [
      "export function Card(props: object) { return null; }",
      "export function formatDate() { return ''; }",
      "export function submit() {}",
      'export const settings = { title: "Guide" };',
    ].join("\n"),
    "content/guide.mdx": [
      'import { Card, formatDate, submit, settings } from "@/Card"',
      "",
      "export const metadata = { title: settings.title };",
      "",
      "<Card onClick={submit} title={settings.title}>{formatDate()}</Card>",
      "",
      "> <Card",
      ">   title={",
      ">     formatDate()",
      ">   }",
      "> />",
      "",
      "```jsx",
      "<Card title={formatDate()} />",
      "```",
    ].join("\r\n"),
    "content/standalone.mdx": "# A standalone document",
    "build/output.mdx": "<Unclosed>",
    "node_modules/external/page.mdx": "<Unclosed>",
  });

  const graph = buildTypeScriptGraph(config);
  const from = "file:content/guide.mdx";
  const evidence = (kind: string, to: string) => graph.edges.find(edge => edge.from === from && edge.to === to
    && edge.kind === kind)?.evidence;
  const site = (line: number, column: number) => ({ file: "content/guide.mdx", line, column });

  expect(evidence("IMPORTS", "file:Card.tsx")).toEqual([{
    ...site(1, 52), import: { specifier: "@/Card", kind: "runtime", resolution: "typescript" },
  }]);
  expect(evidence("RENDERS", "function:Card.tsx#Card")).toEqual([site(5, 2), site(7, 4)]);
  expect(evidence("CALLS", "function:Card.tsx#formatDate")).toEqual([site(5, 48), site(9, 7)]);
  expect(evidence("REFERENCES", "function:Card.tsx#submit")).toEqual([site(5, 16)]);
  expect(evidence("READS", "property:Card.tsx#settings.title")).toEqual([site(5, 40)]);
  expect(graph.nodes).toContainEqual(expect.objectContaining({
    id: "variable:content/guide.mdx#metadata", ...site(3, 14),
  }));
  expect(graph.nodes.map(({ id }) => id)).toContain("file:content/standalone.mdx");
  expect(graph.nodes.some(({ id }) => /mdx\.tsx|file:build\/|file:node_modules\//u.test(id))).toBe(false);
  expect(findDependents(graph, ["function:Card.tsx#Card"]).dependents).toContainEqual(expect.objectContaining({
    id: "file:page.tsx", distance: 2,
  }));
});

test("reports invalid MDX with source evidence and supports MDX-only projects", () => {
  using fixture = createTempDirectory("mdx-only");
  const config = writeTypeScriptProject(fixture.path, {}, {
    "broken.mdx": "# Hello\n\n<Broken>",
    "page.mdx": "export const metadata = {}",
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });

  expect(graph.nodes.map(({ id }) => id)).toEqual([
    "file:broken.mdx", "file:page.mdx", "variable:page.mdx#metadata",
  ]);
  expect(graph.diagnostics).toEqual([expect.objectContaining({
    code: "MDX_PARSE_ERROR", file: "broken.mdx", line: 3, column: 1,
  })]);
});

test("retains an invalid MDX document when there are no successful projections", () => {
  using fixture = createTempDirectory("mdx-invalid-only");
  const config = writeTypeScriptProject(fixture.path, {}, { "broken.mdx": "<Broken>" });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.nodes.map(node => node.id)).toEqual(["file:broken.mdx"]);
  expect(graph.diagnostics?.map(diagnostic => diagnostic.code)).toEqual(["MDX_PARSE_ERROR"]);
  const session = createTypeScriptExperimentSession(config);
  expect(session.baseline.diagnostics).toEqual(graph.diagnostics);
  const empty = session.analyzeExperiment({ removedPaths: new Set(["broken.mdx"]) });
  expect(empty.diagnostics?.map(diagnostic => diagnostic.code)).toEqual(["TS18003"]);
});

test("an empty disk project fails both graph and experiment baseline validation", () => {
  using fixture = createTempDirectory("empty-graph");
  const config = writeTypeScriptProject(fixture.path, {}, {});
  expect(() => buildTypeScriptGraph(config)).toThrow(/TS18003/);
  expect(() => createTypeScriptExperimentSession(config)).toThrow(/TS18003/);
});

test("connects an import resolved to a per-file TypeScript declaration to the MDX document", () => {
  using fixture = createTempDirectory("mdx-declaration");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { module: "nodenext", jsx: "preserve", allowArbitraryExtensions: true },
  }, {
    "package.json": '{"type":"module"}',
    "entry.ts": 'import "./guide.mdx";',
    "guide.d.mdx.ts": "export default function Guide(): any;",
    "guide.mdx": "# Guide",
  });
  const graph = buildTypeScriptGraph(config);

  expect(graph.edges).toContainEqual(expect.objectContaining({
    from: "file:entry.ts", kind: "IMPORTS", to: "file:guide.mdx",
    evidence: [expect.objectContaining({
      import: { kind: "side-effect", resolution: "mdx-declaration", specifier: "./guide.mdx" },
    })],
  }));
});

test("analyzes virtual MDX edits and reports uses left behind by a coordinated rename", () => {
  using fixture = createTempDirectory("mdx-experiment");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    "Card.tsx": "export function Card() { return null; }",
    "guide.mdx": 'import { Card } from "./Card"\n\n<Card />\n',
  });
  const session = createTypeScriptExperimentSession(config);
  const virtual = session.analyzeExperiment({ files: new Map([["guide.mdx", "# An edited draft"]]) });
  const card = "function:Card.tsx#Card";
  const render = { from: "file:guide.mdx", to: card, kind: "RENDERS" };

  expect(session.baseline.edges).toContainEqual(expect.objectContaining(render));
  expect(virtual.edges).not.toContainEqual(expect.objectContaining(render));
  const result = renameTypeScriptFunction(config, card, "Panel", "coordinated");
  expect(result.affectedMdxReferences).toEqual([{
    ...render, evidence: [{ file: "guide.mdx", line: 3, column: 2 }],
  }]);
}, 15_000);

test("projects MDX in a fully in-memory filesystem", () => {
  using fixture = createTempDirectory("mdx-memory");
  const config = join(fixture.path, "tsconfig.json");
  const fileSystem = createFileSystemWithLib([
    [config, JSON.stringify({ compilerOptions })],
    [join(fixture.path, "Card.tsx"), "export function Card() { return null; }"],
    [join(fixture.path, "guide.mdx"), 'import { Card } from "./Card"\n\n<Card />'],
  ]);

  const graph = withTypeScriptProject(config, collectTypeScriptGraph, { fileSystem });
  expect(graph.edges).toContainEqual(expect.objectContaining({
    from: "file:guide.mdx", kind: "RENDERS", to: "function:Card.tsx#Card",
  }));
});
