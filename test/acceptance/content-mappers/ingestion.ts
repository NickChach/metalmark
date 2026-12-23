import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "../../feasibility/vue/fixture.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import {
  checkMapper, config, id, invoke, optIn, panel, project, report, tsc, valid, vueProject, type Diagnostic, type Inspection,
} from "./project.ts";

test("CM-CONFIG / disabled files are listed but never counted as mapped", () => {
  using p = project();
  const result = report<Inspection>(p.dir, "-inspect");
  assert.deepEqual(p.events(), []);
  assert.ok(result.sourceFiles.includes(panel));
  checkMapper(result, "panel-mapper", "disabled", [], [panel]);
});

test("CM-CONFIG / inspection reports the installed mapper version without eligible files", () => {
  using p = project({ "tsconfig.json": JSON.stringify({ ...config, include: ["src/*.ts"] }) });
  for (const enabled of [false, true]) {
    const result = report<Inspection>(p.dir, "-inspect", ...(enabled ? [optIn] : []));
    assert.deepEqual(result.sourceFiles, ["src/money.ts"]);
    checkMapper(result, "panel-mapper", enabled ? "active" : "disabled", [], [], "1.2.3");
  }
  assert.deepEqual(p.events(), []);
});

test("CM-CONFIG / active and disabled inspections are independent", () => {
  using p = project({ [panel]: valid });
  const result = report<Inspection>(p.dir, "inspect", "--run-external-code");
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.sourceFiles, [panel, "src/money.ts"]);
  checkMapper(result, "panel-mapper", "active", [panel], [], "1.2.3");
  const events = p.events();
  assert.ok(events.some(e => e.method === "launch"));
  checkMapper(report(p.dir, "-inspect"), "panel-mapper", "disabled", [], [panel]);
  assert.deepEqual(p.events(), events);
});

const base = {
  ...config, exclude: ["src/ignored"], contentMappers: [
    { package: "panel-mapper", options: { mode: "inherited" } },
    { package: "other-mapper", extensions: [".tile"], options: { mode: "explicit" } },
  ],
};
const inherited = {
  "base.json": JSON.stringify(base),
  "tsconfig.json": JSON.stringify({ extends: "./base.json" }),
  [panel]: valid,
  "src/ignored/Hidden.panel": "export const ignored: never = 1",
  "src/Tile.tile": "export const tile = true",
  "src/Unused.other": "export const ignored: never = 1",
  "src/main.ts": 'import { widget } from "../shared/Widget.panel"\nexport const selected = widget',
  "shared/Widget.panel": "export const widget = 1",
  "shared/Unrelated.panel": "export const ignored: never = 1",
};

function verifySelection(p: ReturnType<typeof project>) {
  assert.deepEqual(p.transforms().sort((a, b) => a.file.localeCompare(b.file)), [
    { name: "panel-mapper", file: "shared/Widget.panel", options: { mode: "inherited" } },
    { name: "panel-mapper", file: panel, options: { mode: "inherited" } },
    { name: "other-mapper", file: "src/Tile.tile", options: { mode: "explicit" } },
  ]);
}

test("CM-CONFIG / compiler control verifies inherited eligibility and options", () => {
  using p = project(inherited);
  const control = runCli(tsc, p.dir, ["--runExternalCode", "--pretty", "false"], 30_000);
  assert.equal(control.status, 0, control.stdout + control.stderr);
  verifySelection(p);
});

test("CM-CONFIG / multiple mappers preserve options, exclusions and import-only sources", () => {
  using p = project(inherited);
  const result = report<Inspection>(p.dir, "-inspect", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.rootFiles, [panel, "src/Tile.tile", "src/main.ts", "src/money.ts"]);
  assert.deepEqual(result.sourceFiles, ["shared/Widget.panel", ...result.rootFiles]);
  assert.equal(result.contentMappers?.length, 2);
  checkMapper(result, "panel-mapper", "active", [panel, "shared/Widget.panel"], [], "1.2.3");
  checkMapper(result, "other-mapper", "active", ["src/Tile.tile"], [], "1.2.3");
  verifySelection(p);
});

for (const scenario of ["scoped first", "unscoped first", "package alias"]) {
  for (const status of ["active", "disabled", "failed"]) {
    test(`CM-CONFIG / mapper identity with ${scenario} when ${status}`, () => {
      const other = scenario === "package alias" ? "other-mapper" : "@fixture/panel-mapper";
      const tile = "src/Tile.other";
      const registrations = [{ package: "panel-mapper", options: { crash: status === "failed" } }, { package: other }];
      if (scenario === "scoped first") registrations.reverse();
      using p = project({
        "tsconfig.json": JSON.stringify({ ...config, contentMappers: registrations }),
        [panel]: valid, [tile]: "export const tile = true",
      });
      p.installMapper(other, ".other", other, "2.0.0");
      if (scenario === "package alias") p.installMapper("panel-mapper", ".panel", "@fixture/original-mapper");

      const disabled = status === "disabled";
      const result = report<Inspection>(p.dir, "-inspect", ...(disabled ? [] : [optIn]));
      if (disabled) assert.deepEqual(p.events(), []);
      else assert.deepEqual(p.transforms().map(t => [t.file, t.name]).sort(), [[panel, "panel-mapper"], [tile, other]]);
      const expectedCodes = disabled ? ["TS18068"] : status === "failed" ? ["TS18069"] : [];
      assert.deepEqual(result.diagnostics?.map(d => d.code) ?? [], expectedCodes);
      assert.equal(result.contentMappers?.length, 2);
      const active = status === "active";
      checkMapper(result, "panel-mapper", status, active ? [panel] : [], active ? [] : [panel], "1.2.3");
      checkMapper(result, other, disabled ? "disabled" : "active", disabled ? [] : [tile], disabled ? [tile] : [], "2.0.0");
    });
  }
}

test("CM-CONFIG / mapper identity distinguishes versions of the same package by relative path", () => {
  const contentMappers = [{ package: "panel-mapper" }, { package: "./local" }];
  using p = project({
    "tsconfig.json": JSON.stringify({ ...config, contentMappers }),
    "src/Tile.other": "export const tile = true",
  });
  p.installMapper("other-mapper", ".other", "panel-mapper", "2.0.0");
  renameSync(join(p.dir, "node_modules/other-mapper"), join(p.dir, "local"));
  const result = report<Inspection>(p.dir, "-inspect");
  assert.deepEqual(p.events(), []);
  assert.equal(result.contentMappers?.length, 2);
  checkMapper(result, "panel-mapper", "disabled", [], [panel], "1.2.3");
  checkMapper(result, "./local", "disabled", [], ["src/Tile.other"], "2.0.0");
});

for (const scenario of ["package alias", "relative path", "shared manifest name"]) {
  test(`CM-CONFIG / startup failure with ${scenario}`, () => {
    const registration = scenario === "relative path" ? "./local" : "other-mapper";
    const manifest = scenario === "shared manifest name" ? "panel-mapper" : "@fixture/original-mapper";
    const contentMappers = [{ package: "panel-mapper" }, { package: registration }];
    const tile = "src/Tile.other";
    using p = project({
      "tsconfig.json": JSON.stringify({ ...config, contentMappers }),
      [panel]: valid, [tile]: valid,
    });
    p.installMapper("other-mapper", ".other", manifest, "2.0.0");
    const directory = join(p.dir, "node_modules/other-mapper");
    writeFileSync(join(directory, "mapper.mjs"), "process.exit(22)\n");
    if (registration === "./local") renameSync(directory, join(p.dir, registration));

    const result = invoke(p.dir, "-inspect", optIn);
    assert.deepEqual(p.transforms().map(t => [t.name, t.file]), [["panel-mapper", panel]]);
    if (scenario === "shared manifest name") {
      // TS18099 identifies neither the version nor the original file.
      assert.equal(result.status, 1);
      assert.equal(result.stdout.trim(), "");
      assert.match(result.stderr, /Cannot uniquely attribute .*TS18099.*panel-mapper/);
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    const inspection: Inspection = JSON.parse(result.stdout);
    assert.deepEqual(inspection.diagnostics?.map(d => d.code), ["TS18099"]);
    checkMapper(inspection, registration, "failed", [], [tile], "2.0.0");
    checkMapper(inspection, "panel-mapper", "active", [panel], [], "1.2.3");
  });
}

test("CM-CONFIG / ambiguous mapper identity fails inspection without guessing", () => {
  const contentMappers = [{ package: "panel-mapper" }, { package: "other-mapper" }];
  using p = project({ "tsconfig.json": JSON.stringify({ ...config, contentMappers }) });
  p.installMapper("other-mapper", ".other", "panel-mapper");
  const result = invoke(p.dir, "-inspect");
  assert.deepEqual(p.events(), []);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot uniquely match content mapper 'panel-mapper@1\.2\.3'/);
});

test("CM-CONFIG / mapper include narrows the project glob", () => {
  const file = "src/components/visible.panel";
  using p = project({
    "tsconfig.json": JSON.stringify({ ...config, contentMappers: [{ package: "panel-mapper", include: ["src/components/**/*"] }] }),
    [file]: valid.replace("./money", "../money"),
  });
  const result = report<Inspection>(p.dir, "-inspect", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.sourceFiles, [file, "src/money.ts"]);
  checkMapper(result, "panel-mapper", "active", [file], [], "1.2.3");
  assert.deepEqual([...new Set(p.transforms().map(t => t.file))], [file]);
});

test("CM-CONFIG / child registrations replace inherited mappers", () => {
  using p = project({
    "base.json": JSON.stringify(config),
    "tsconfig.json": JSON.stringify({ extends: "./base.json", contentMappers: [{ package: "other-mapper" }] }),
    "src/Child.other": "export const child = true",
  });
  const result = report<Inspection>(p.dir, "-inspect", optIn);
  assert.deepEqual(result.sourceFiles, ["src/Child.other", "src/money.ts"]);
  assert.deepEqual([...new Set(p.events().map(e => e.name))], ["other-mapper"]);
  assert.deepEqual(result.contentMappers?.map(entry => entry.package), ["other-mapper"]);
  checkMapper(result, "other-mapper", "active", ["src/Child.other"], [], "1.2.3");
});

test("CM-CONFIG / solution reference and selected project remain separate", () => {
  using p = project({
    "solution.json": JSON.stringify({ files: [], references: [{ path: "./tsconfig.json" }] }),
    [panel]: valid,
  });
  const solution = report<Inspection>(p.dir, "-inspect", "-project", "solution.json", optIn);
  assert.deepEqual(solution.projectReferences, ["tsconfig.json"]);
  assert.deepEqual(solution.sourceFiles, []);
  assert.ok(solution.diagnostics?.some(d => d.code === "SOLUTION_CONFIG"));
  const app = report<Inspection>(p.dir, "-inspect", "-project", solution.projectReferences[0], optIn);
  checkMapper(app, "panel-mapper", "active", [panel], [], "1.2.3");
});

interface Graph extends Inspection {
  edges: { from: string; kind: string; to: string; evidence: { import?: { resolution: string } }[] }[];
}

const mixed = {
  ...inherited,
  "base.json": JSON.stringify({ ...base, compilerOptions: { ...config.compilerOptions, paths: { "@money": ["./src/money.ts"] } } }),
  "tsconfig.json": JSON.stringify({ extends: "./base.json", files: ["outside.panel"], references: [{ path: "./lib" }] }),
  "lib/tsconfig.json": JSON.stringify({ compilerOptions: { composite: true }, files: ["lib.ts"] }),
  "lib/lib.ts": "export const lib = 1",
  "outside.panel": valid.replace("./money", "@money"),
  "src/Tile.tile": valid,
  "guide.mdx": 'import { price } from "@money"\n\n{price(4)}',
};

test("CM-MDX / compiler control verifies the mixed project before augmentation", () => {
  using p = project(mixed);
  const control = runCli(tsc, p.dir, ["--runExternalCode", "--pretty", "false"], 30_000);
  assert.equal(control.status, 0, control.stdout + control.stderr);
  assert.deepEqual(p.transforms().map(t => t.file).sort(), ["outside.panel", "shared/Widget.panel", panel, "src/Tile.tile"]);
});

test("CM-MDX / augmentation preserves inherited aliases, explicit roots and mapper eligibility", () => {
  using p = project(mixed);
  const graph = report<Graph>(p.dir, "-graph", optIn);
  assert.deepEqual(graph.diagnostics ?? [], []);
  assert.deepEqual(graph.sourceFiles, ["outside.panel", "shared/Widget.panel", panel, "src/Tile.tile", "src/main.ts", "src/money.ts"]);
  const callers = graph.edges.filter(edge => edge.kind === "CALLS" && edge.to === id).map(edge => edge.from).sort();
  assert.deepEqual(callers, [
    "file:guide.mdx", "variable:outside.panel#total", "variable:src/Card.panel#total", "variable:src/Tile.tile#total",
  ]);
  assert.ok(graph.edges.some(edge => edge.from === "file:src/main.ts" && edge.to === "file:shared/Widget.panel"
    && edge.kind === "IMPORTS" && edge.evidence[0].import?.resolution === "typescript"));
  assert.ok(!p.transforms().some(t => t.file.includes("Hidden") || t.file.includes("Unrelated")));
  for (const [file, text] of Object.entries(mixed)) assert.equal(readFileSync(join(p.dir, file), "utf8"), text);
});

const components = Object.keys(fixture).filter(file => file.endsWith(".vue"));

test("CM-CONFIG / real Vue compiler control locates the intentional template error", () => {
  using p = vueProject();
  const result = runCli(tsc, p.path, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /src\/Invalid\.vue\(5,27\): error TS2345/);
  assert.equal(result.stdout.match(/error TS/g)?.length, 1, result.stdout);
});

test("CM-CONFIG / real Vue inspection reports the five original mapped sources", () => {
  using p = vueProject();
  const result = report<Inspection>(p.path, "-inspect", optIn);
  assert.deepEqual(result.sourceFiles, Object.keys(fixture).filter(file => file.startsWith("src/")).sort());
  checkMapper(result, "@vue/content-mapper", "active", components, [], "4.0.0-alpha.14");
  assert.deepEqual(result.diagnostics?.map(d => [d.file, d.code, d.line, d.column]), [["src/Invalid.vue", "TS2345", 5, 27]]);
});

test("CM-MDX / real Vue and MDX both resolve their shared utility", () => {
  using p = vueProject();
  const graph = report<Graph>(p.path, "-graph", optIn);
  assert.deepEqual(graph.diagnostics?.map(d => [d.file, d.code]), [["src/Invalid.vue", "TS2345"]]);
  for (const file of ["src/ProductCard.vue", "guide.mdx"]) {
    const edges = graph.edges.filter(edge => edge.kind === "IMPORTS" && edge.from === "file:" + file && edge.to === "file:src/money.ts");
    assert.equal(edges.length, 1, "Missing or duplicate import from " + file);
    assert.equal(edges[0].evidence[0].import?.resolution, "typescript");
  }
  for (const [file, text] of Object.entries(fixture)) assert.equal(readFileSync(join(p.path, file), "utf8"), text);
});

test("CM-MDX / a native experiment rechecks real Vue and MDX callers", () => {
  using p = vueProject();
  const result = report<{ introducedDiagnostics: Diagnostic[]; resolvedDiagnostics: Diagnostic[] }>(
    p.path, "-experiment", "-symbol", "function:src/money.ts#formatPrice", "-parameters", "value: string", optIn,
  );
  const location = (d: Diagnostic) => `${d.file}:${d.line}:${d.column} ${d.code}`;
  assert.deepEqual(result.introducedDiagnostics.map(location).sort(), [
    "guide.mdx:3:23 TS2345", "src/ProductCard.vue:10:32 TS2345", "src/ProductCard.vue:14:37 TS2345", "src/ProductCard.vue:9:21 TS2345",
  ]);
  assert.deepEqual(result.resolvedDiagnostics.map(location), ["src/Invalid.vue:5:27 TS2345"]);
  for (const [file, text] of Object.entries(fixture)) assert.equal(readFileSync(join(p.path, file), "utf8"), text);
});
