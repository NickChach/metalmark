import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findDependents } from "../src/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../src/typescript-graph.ts";

test("resolves TSX component bindings and traces render paths with one location per tag", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-render-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { jsx: "preserve", module: "esnext", moduleResolution: "bundler", types: [] },
    files: ["page.tsx"],
  }));
  writeFileSync(join(fixture.path, "components.tsx"), [
    "export default function Hero() { return <main />; }",
    "export const Card = () => <article />;",
    "export const { Label } = { Label: () => <span /> };",
    "export function badge() { return <span />; }",
    "export function div() { return <main />; }",
  ].join("\n"));
  writeFileSync(join(fixture.path, "barrel.ts"), 'export { default as Banner, div } from "./components";');
  const external = join(fixture.path, "node_modules", "external");
  mkdirSync(external, { recursive: true });
  writeFileSync(join(external, "index.d.ts"), "export function Remote(): any;");
  writeFileSync(join(fixture.path, "page.tsx"), [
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
  ].join("\n"));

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
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-jsx-"));
  const configPath = join(fixture.path, "jsconfig.json");
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: { allowJs: true, jsx: "preserve", module: "esnext", moduleResolution: "bundler", types: [] },
    files: ["page.jsx"],
  }));
  writeFileSync(join(fixture.path, "page.jsx"), [
    "function Hero() { return <main />; }",
    "export function Page() { return [1].map(() => <Hero />); }",
  ].join("\n"));

  const graph = buildTypeScriptGraph(configPath);
  expect(graph.edges).toEqual([{
    from: "function:page.jsx#Page",
    kind: "RENDERS",
    to: "function:page.jsx#Hero",
    evidence: [{ file: "page.jsx", line: 2, column: 48 }],
  }]);
});
