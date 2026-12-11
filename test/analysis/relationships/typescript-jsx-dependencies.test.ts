import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

test("resolves TSX component bindings and traces render paths with one location per tag", () => {
  using fixture = createTempDirectory("render");
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { jsx: "preserve", module: "esnext", moduleResolution: "bundler", types: [] },
    files: ["page.tsx"],
  }, {
    "components.tsx": [
      "export default function Hero() { return <main />; }",
      "export const Card = () => <article />;",
      "export const { Label } = { Label: () => <span /> };",
      "export function badge() { return <span />; }",
      "export function div() { return <main />; }",
    ].join("\n"),
    "barrel.ts": 'export { default as Banner, div } from "./components";',
    "node_modules/external/index.d.ts": "export function Remote(): any;",
    "page.tsx": [
      'import PrimaryHero from "./components";',
      'import { Banner as Promo, div } from "./barrel";',
      'import * as UI from "./components";',
      'import { Remote } from "external";',
      "class Shell {",
      "  render() {",
      "    return <PrimaryHero>",
      "      <Promo />",
      "    </PrimaryHero>;",
      "  }",
      "}",
      "export const Page = () => <Shell />;",
      "function Catalog() {",
      "  const dynamic: typeof UI = { ...UI };",
      "  return <>",
      "    <UI.Card><UI.Label /></UI.Card>",
      "    <UI.badge />",
      "    <div /><custom-widget /><svg:path /><Missing /><Remote /><dynamic.Card />",
      "  </>;",
      "}",
      "function Shadow(PrimaryHero: () => unknown) { return <PrimaryHero />; }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath);
  const hero = "function:components.tsx#Hero";
  const shell = "class:page.tsx#Shell";
  const page = "variable:page.tsx#Page";
  const catalog = "function:page.tsx#Catalog";
  const render = (from: string, to: string, ...locations: [number, number][]) => ({
    from,
    kind: "RENDERS",
    to,
    evidence: locations.map(([line, column]) => ({ file: "page.tsx", line, column })),
  });
  const shellRendersHero = render(shell, hero, [7, 13], [8, 8]);
  const pageRendersShell = render(page, shell, [12, 28]);
  expect(graph.edges.filter(({ kind }) => kind === "RENDERS")).toEqual([
    shellRendersHero,
    render(catalog, "function:components.tsx#badge", [17, 6]),
    render(catalog, "variable:components.tsx#Card", [16, 6]),
    render(catalog, "variable:components.tsx#Label", [16, 15]),
    pageRendersShell,
  ]);
  expect(findDependents(graph, [hero]).dependents).toEqual([
    { id: shell, targetId: hero, distance: 1, path: [shellRendersHero] },
    { id: page, targetId: hero, distance: 2, path: [pageRendersShell, shellRendersHero] },
  ]);
});

test("finds render dependencies in JavaScript projects with JSX enabled", () => {
  using fixture = createTempDirectory("jsx");
  const configPath = join(fixture.path, "jsconfig.json");
  writeFixtureFiles(fixture.path, {
    "jsconfig.json": JSON.stringify({
      compilerOptions: { allowJs: true, jsx: "preserve", module: "esnext", moduleResolution: "bundler", types: [] },
      files: ["page.jsx"],
    }),
    "page.jsx": [
      "function Hero() { return <main />; }",
      "export function Page() { return [1].map(() => <Hero />); }",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.edges).toEqual([{
    from: "function:page.jsx#Page",
    kind: "RENDERS",
    to: "function:page.jsx#Hero",
    evidence: [{ file: "page.jsx", line: 2, column: 48 }],
  }]);
});

test("attributes renders in directly default-exported arrows and function expressions to the file", () => {
  using fixture = createTempDirectory("render-default-expression");
  const configPath = writeTypeScriptProject(fixture.path, {
    compilerOptions: { jsx: "preserve", module: "esnext", moduleResolution: "bundler", allowJs: true, noEmit: true, types: [] },
  }, {
    "Card.tsx": "export default function Card() { return null; }",
    "arrow.tsx": 'import Card from "./Card";\nexport default (() => <Card></Card>);',
    "expression.jsx": 'import Card from "./Card";\nexport default (function () { return <Card />; });',
    "element.tsx": 'import Card from "./Card";\nexport default <Card />;',
    "binding.tsx": 'import Card from "./Card";\nconst Page = () => <Card />; export default Page;',
    "named.tsx": 'import Card from "./Card";\nexport default function Page() { return <Card />; }',
  });

  const graph = buildTypeScriptGraph(configPath, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const target = "function:Card.tsx#Card";
  const renders = graph.edges.filter(({ kind }) => kind === "RENDERS");
  expect(renders.map(({ from, to, evidence }) => [from, to, evidence])).toEqual([
    ["file:arrow.tsx", target, [{ file: "arrow.tsx", line: 2, column: 24 }]],
    ["file:element.tsx", target, [{ file: "element.tsx", line: 2, column: 17 }]],
    ["file:expression.jsx", target, [{ file: "expression.jsx", line: 2, column: 39 }]],
    ["function:named.tsx#Page", target, [{ file: "named.tsx", line: 2, column: 42 }]],
    ["variable:binding.tsx#Page", target, [{ file: "binding.tsx", line: 2, column: 21 }]],
  ]);
  expect(findDependents(graph, [target], 1, { edgeKinds: new Set(["RENDERS"]) }).dependents.map(({ id }) => id))
    .toEqual(renders.map(({ from }) => from));
});
