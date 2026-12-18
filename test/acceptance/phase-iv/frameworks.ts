import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import type { DependencyEdge } from "../../../src/graph/dependency-graph.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";
import { createTempDirectory, project, report } from "./project.ts";

const compilerOptions = { strict: true, module: "esnext", moduleResolution: "bundler", types: [], jsx: "preserve" };

test("frameworks / JSX follows re-exported components but excludes a shadowing parameter", () => {
  using dir = createTempDirectory("jsx");
  writeTypeScriptProject(dir.path, { compilerOptions }, {
    "card.tsx": "export function Card() { return null; }",
    "ui.ts": 'export { Card as Tile } from "./card";',
    "page.tsx": [
      'import { Tile } from "./ui";',
      "export function Page() { return <Tile />; }",
      "export function Other(Tile: () => null) { return <Tile />; }",
    ].join("\n"),
  });
  const graph = report<GraphReport>(dir.path, "-graph");
  assert.deepEqual(graph.diagnostics ?? [], []);
  assert.deepEqual(graph.edges.filter(edge => edge.kind === "RENDERS"), [{
    from: "function:page.tsx#Page", to: "function:card.tsx#Card", kind: "RENDERS",
    evidence: [{ file: "page.tsx", line: 2, column: 34 }],
  }]);
});

test("frameworks / Electron connects literal channels to handlers and excludes unrelated and dynamic invocations", () => {
  using dir = createTempDirectory("electron");
  project(dir.path, {
    "node_modules/electron/package.json": '{"name":"electron","types":"index.d.ts"}',
    "node_modules/electron/index.d.ts": [
      "export const ipcMain: { handle(channel: string, fn: () => number): void };",
      "export const ipcRenderer: { invoke(channel: string): Promise<unknown> };",
    ].join("\n"),
    "main.ts": [
      'import { ipcMain } from "electron";',
      "export function load() { return 42; }",
      'ipcMain.handle("items:list", load);',
    ].join("\n"),
    "view.ts": [
      'import { ipcRenderer as ipc } from "electron";',
      'export function show() { return ipc.invoke("items:list"); }',
      'export function other() { return ipc.invoke("items:save"); }',
      "export function dynamic(name: string) { return ipc.invoke(name); }",
    ].join("\n"),
  });
  const result = report<{ dependents: { id: string; path: DependencyEdge[] }[]; diagnostics?: unknown[] }>(
    dir.path, "-impact", "-symbol", "function:main.ts#load", "-edge-kind", "IPC",
  );
  assert.deepEqual(result.diagnostics ?? [], []);
  const views = result.dependents.filter(d => d.id.startsWith("function:view.ts#"));
  assert.deepEqual(views.map(d => d.id), ["function:view.ts#show"]);
  assert.deepEqual(views[0].path.map(e => e.to), [
    "ipc-channel:invoke:items:list", "ipc-handler:main.ts#invoke:items:list", "function:main.ts#load",
  ]);
  assert.equal(views[0].path[0].evidence[0].ipc?.role, "invoke");
});

test("frameworks / MDX preserves render evidence in the document and ignores fenced examples", () => {
  using dir = createTempDirectory("mdx");
  writeTypeScriptProject(dir.path, { compilerOptions }, {
    "badge.ts": "export function Badge() { return null; }",
    "guide.mdx": ['import { Badge } from "./badge"', "", "<Badge />", "", "~~~jsx", "<Badge />", "~~~"].join("\n"),
  });
  const graph = report<GraphReport>(dir.path, "-graph");
  assert.deepEqual(graph.diagnostics ?? [], []);
  assert.deepEqual(graph.edges.filter(e => e.kind === "RENDERS"), [{
    from: "file:guide.mdx", to: "function:badge.ts#Badge", kind: "RENDERS",
    evidence: [{ file: "guide.mdx", line: 3, column: 2 }],
  }]);
});

test("frameworks / Next App Router infers nested layouts across route groups without including sibling layouts", () => {
  using dir = createTempDirectory("routes");
  writeTypeScriptProject(dir.path, { compilerOptions }, {
    "app/layout.tsx": "export default function Root() { return null; }",
    "app/(shop)/layout.tsx": "export default function Shop() { return null; }",
    "app/(shop)/[id]/page.tsx": "export default function Item() { return null; }",
    "app/admin/layout.tsx": "export default function Admin() { return null; }",
    "app/admin/page.tsx": "export default function Settings() { return null; }",
    "app/(shop)/helpers.ts": "export function helper() {}",
    "next.config.js": 'throw new Error("executable configuration was loaded");',
  });
  interface LayoutEdge { from: string; to: string; kind: string; evidence: { file: string; confidence: string }[] }
  const graph = report<{ edges: LayoutEdge[]; diagnostics?: unknown[] }>(dir.path, "-graph", "-framework", "next");
  assert.deepEqual(graph.diagnostics ?? [], []);
  const layouts = graph.edges.filter(e => e.kind === "LAYOUT");
  assert.deepEqual(layouts.map(e => [e.from, e.to]).sort(), [
    ["file:app/(shop)/[id]/page.tsx", "file:app/(shop)/layout.tsx"],
    ["file:app/(shop)/layout.tsx", "file:app/layout.tsx"],
    ["file:app/admin/page.tsx", "file:app/admin/layout.tsx"],
    ["file:app/admin/layout.tsx", "file:app/layout.tsx"],
  ].sort());
  for (const edge of layouts) {
    assert.equal(edge.evidence[0].confidence, "inferred");
    assert.equal("file:" + edge.evidence[0].file, edge.from);
  }
});
