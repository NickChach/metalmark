import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import type { testsForSymbols } from "../../../src/analysis/test-prioritisation.ts";
import type { findDependents } from "../../../src/graph/dependency-traversal.ts";
import type { ProjectDiagnostic, ProjectReportMetadata } from "../../../src/project/typescript-project-diagnostics.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { commitBaseline } from "../phase-iii/project.ts";
import {
  card, copiedStatements, coverageProject, failedStartup, incompatibleVue, invalidOption, invalidResult, sourceErrors, suite, typeErrors,
} from "./diagnostic-project.ts";
import { checkMapper, config, id, invoke, optIn, panel, project, report, tsc, valid, vueProject, type Inspection } from "./project.ts";
import { badge, controls, dynamicFiles, files } from "./vue-project.ts";

type Impact = ReturnType<typeof findDependents> & ProjectReportMetadata;
type Selection = ReturnType<typeof testsForSymbols>;

function error(file: string, line: number, column: number, code: string, message: string): ProjectDiagnostic {
  return { file, line, column, code, message, severity: "error" };
}

const argument = (type: string) => `Argument of type '${type}' is not assignable to parameter of type 'number'.`;
const application = [
  error(card, 3, 20, "TS2345", argument("boolean")),
  error(card, 6, 21, "TS2345", argument("string")),
  error(card, 6, 40, "TS2345", argument("string")),
  error("src/main.ts", 1, 14, "TS2322", "Type 'string' is not assignable to type 'number'."),
];
const option = error("tsconfig.json", 20, 24, "vue1", "Unknown option 'wrongOption'.");
const authored = [4, 14].map(column => error(panel, 2, column, "fixture2322", "Bad input"));

function compiler(dir: string, status = 2) {
  const result = runCli(tsc, dir, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(result.status, status, result.stderr + result.stdout);
  return result.stdout.trim();
}

function checkCompiler(dir: string, expected: ProjectDiagnostic[]) {
  const lines = expected.map(d => `${d.file}(${d.line},${d.column}): ${d.severity} ${d.code}: ${d.message}`);
  assert.deepEqual(compiler(dir).split("\n").sort(), lines.sort());
}

test("CM-DIAGNOSTICS / compiler control locates script, template and native errors", () => {
  using p = vueProject(typeErrors);
  checkCompiler(p.path, application);
});

test("CM-DIAGNOSTICS / compiler control distinguishes Vue options and Vue source failures", () => {
  using badOption = vueProject(invalidOption);
  checkCompiler(badOption.path, [option]);
  using incompatible = vueProject(incompatibleVue);
  assert.match(compiler(incompatible.path), /^src\/Card\.vue\(1,1\): error vue7: .*TypeScript 7\.1.*6\.0\.0.*$/);
});

test("CM-DIAGNOSTICS / compiler control retains distinct original mapper sites once", () => {
  using p = sourceErrors();
  checkCompiler(p.dir, authored);
});

test("CM-DIAGNOSTICS / compiler control distinguishes startup failure and an invalid verbatim segment", () => {
  using startup = project(failedStartup);
  assert.match(compiler(startup.dir), /^error TS18099: .*panel-mapper.*initialized/);
  using invalid = project(invalidResult);
  assert.match(compiler(invalid.dir), /^src\/Card\.panel\(1,1\): error TS18073: .*panel-mapper.*verbatim/);
});

test("CM-DIAGNOSTICS / compiler control accepts the dynamic component and the projection without mappings", () => {
  using dynamic = vueProject(dynamicFiles);
  assert.equal(compiler(dynamic.path, 0), "");
  using unmapped = coverageProject("missing mappings");
  assert.equal(compiler(unmapped.dir, 0), "");
  assert.deepEqual(unmapped.transforms().map(t => t.file), [panel]);
});

test("CM-DIAGNOSTICS / type errors leave Vue coverage active at original UTF-16 locations", () => {
  using p = vueProject(typeErrors);
  const inspection = report<Inspection>(p.path, "-inspect", optIn);
  checkMapper(inspection, "@vue/content-mapper", "active", [card], []);
  assert.deepEqual(inspection.diagnostics, application);
});

test("CM-DIAGNOSTICS / fresh processes repeat the same ordered findings without double mapping", () => {
  using p = vueProject(typeErrors);
  const graph = () => report<GraphReport>(p.path, "-graph", optIn);
  const first = graph();
  assert.deepEqual(first.diagnostics, application);
  assert.deepEqual(graph().diagnostics, first.diagnostics);
  const calls = first.edges.filter(e => e.to === id && e.kind === "CALLS");
  assert.deepEqual(calls.flatMap(e => e.evidence.map(s => [s.file, s.line, s.column])).sort(),
    [[card, 3, 14], [card, 6, 15], [card, 6, 34], [suite, 3, 23]]);
});

test("CM-DIAGNOSTICS / impact and tests retain usable results alongside application errors", () => {
  using p = vueProject(typeErrors);
  const impact = report<Impact>(p.path, "-impact", "-symbol", id, optIn);
  assert.deepEqual(impact.diagnostics, application);
  assert.ok(impact.dependents.some(d => d.id === "file:" + card && d.distance === 1));
  const selected = report<Selection>(p.path, "-tests", "-symbol", id, optIn);
  assert.deepEqual(selected.diagnostics, application);
  assert.deepEqual(selected.tests.map(t => t.file), [suite]);
});

test("CM-DIAGNOSTICS / a Vue option error belongs to the original configuration", () => {
  using p = vueProject(invalidOption);
  assert.deepEqual(report<Inspection>(p.path, "-inspect", optIn).diagnostics, [option]);
});

test("CM-DIAGNOSTICS / an MDX-only Vue import preserves mapper option diagnostics", () => {
  const settings = JSON.parse(invalidOption["tsconfig.json"]);
  using p = vueProject({
    ...invalidOption,
    "tsconfig.json": JSON.stringify({ ...settings, include: ["src/*.ts"] }, null, 2),
    "src/main.ts": "export const total = 1",
    "guide.mdx": "import Card from './src/Card.vue'\n\n<Card />\n",
  });
  assert.deepEqual(report<Inspection>(p.path, "-inspect", optIn).sourceFiles, ["src/main.ts"]);
  assert.deepEqual(report<GraphReport>(p.path, "-graph", optIn).diagnostics, [option]);
});

test("CM-DIAGNOSTICS / MDX discovery preserves inherited mapper options without a file location", () => {
  using p = vueProject({
    ...invalidOption,
    "base.json": JSON.stringify({ ...JSON.parse(invalidOption["tsconfig.json"]), include: ["src/*.ts"] }),
    "tsconfig.json": '{"extends":"./base.json"}',
    "src/main.ts": "export const total = 1",
    "guide.mdx": "import Card from './src/Card.vue'\n\n<Card />\n",
  });
  assert.deepEqual(report<Inspection>(p.path, "-inspect", optIn).diagnostics ?? [], []);
  const expected = [{ code: option.code, severity: option.severity, message: option.message }];
  for (const command of ["-graph", "-impact", "-tests"]) {
    const args = command === "-graph" ? [] : ["-symbol", "file:" + card];
    assert.deepEqual(report<ProjectReportMetadata>(p.path, command, optIn, ...args).diagnostics, expected, command);
  }
});

test("CM-DIAGNOSTICS / a Vue transform reporting an incompatible compiler cannot count as mapped", () => {
  using p = vueProject(incompatibleVue);
  const inspection = report<Inspection>(p.path, "-inspect", optIn);
  const message = inspection.diagnostics?.find(d => d.code === "vue7")?.message;
  assert.ok(message && /TypeScript 7\.1.*6\.0\.0/.test(message));
  assert.deepEqual(inspection.diagnostics, [error(card, 1, 1, "vue7", message)]);
  checkMapper(inspection, "@vue/content-mapper", "failed", [], [card]);
});

test("CM-DIAGNOSTICS / mapper errors outside copied spans keep their prefix and original sites", () => {
  using p = sourceErrors();
  for (const command of ["-inspect", "-graph", "-calls", "-symbols"]) {
    assert.deepEqual(report<ProjectReportMetadata>(p.dir, command, optIn).diagnostics, authored, command);
  }
});

test("CM-DIAGNOSTICS / MDX discovery retains both mapper findings on the imported document", () => {
  using p = sourceErrors(true);
  assert.deepEqual(report<Inspection>(p.dir, "-inspect", optIn).sourceFiles, ["src/money.ts"]);
  assert.deepEqual(p.transforms(), []);
  const graph = report<GraphReport>(p.dir, "-graph", optIn);
  assert.ok(p.transforms().some(t => t.file === panel));
  assert.deepEqual(graph.diagnostics, authored);
});

test("CM-DIAGNOSTICS / MDX augmentation keeps a single disabled warning at the original JSONC entry", () => {
  for (const roots of [["src/money.ts"], ["src/money.ts", panel]]) {
    const text = `{
  "files": ${JSON.stringify(roots)}, // explicit roots
  "compilerOptions": ${JSON.stringify(config.compilerOptions)},
  "contentMappers": ${JSON.stringify(config.contentMappers)},
}`;
    using p = project({
      "tsconfig.json": text,
      "src/guide.mdx": "import { total } from './Card.panel'\n\n{total}\n",
    });
    const graph = report<GraphReport>(p.dir, "-graph");
    const warnings = graph.diagnostics?.filter(d => d.code === "TS18068");
    assert.deepEqual(warnings?.map(d => [d.file, d.line, d.column]), [["tsconfig.json", 4, 3]]);
    assert.deepEqual(p.events(), []);
    assert.equal(readFileSync(join(p.dir, "tsconfig.json"), "utf8"), text);
  }
});

test("CM-DIAGNOSTICS / failed initialisation cannot claim a successful transformation", () => {
  using p = project(failedStartup);
  const inspection = report<Inspection>(p.dir, "-inspect", optIn);
  assert.deepEqual(inspection.diagnostics, [{
    code: "TS18099", severity: "error", message: "The content mapper 'panel-mapper' could not be initialized.",
  }]);
  checkMapper(inspection, "panel-mapper", "failed", [], [panel]);
});

test("CM-DIAGNOSTICS / failed initialisation leaves a second mapper active", () => {
  using p = project({
    ...failedStartup, "src/Good.other": valid,
    "tsconfig.json": JSON.stringify({ ...config, contentMappers: [...config.contentMappers, { package: "other-mapper" }] }),
  });
  const inspection = report<Inspection>(p.dir, "-inspect", optIn);
  checkMapper(inspection, "panel-mapper", "failed", [], [panel]);
  checkMapper(inspection, "other-mapper", "active", ["src/Good.other"], []);
});

test("CM-DIAGNOSTICS / a rejected verbatim mapping leaves only its healthy sibling mapped", () => {
  using p = project(invalidResult);
  const inspection = report<Inspection>(p.dir, "-inspect", optIn);
  assert.deepEqual(inspection.diagnostics?.map(d => [d.file, d.line, d.column, d.code]), [[panel, 1, 1, "TS18073"]]);
  assert.match(inspection.diagnostics[0].message, /panel-mapper.*verbatim/);
  checkMapper(inspection, "panel-mapper", "failed", ["src/Good.panel"], [panel]);
});

// Metalmark owns these warnings. The compiler controls above establish that neither input
// produces a compiler error. Leave the choice of public warning codes to the implementation.
function checkLimitation(result: ProjectReportMetadata, file: string, reason: RegExp) {
  const findings = result.diagnostics ?? [];
  assert.equal(findings.length, 1, JSON.stringify(findings));
  const [issue] = findings;
  assert.equal(issue.file, file);
  assert.equal(issue.severity, "warning");
  assert.ok(issue.code);
  assert.doesNotMatch(issue.code, /^(TS|vue|fixture)\d+$/);
  assert.match(issue.message, reason);
  return issue;
}

test("CM-DIAGNOSTICS / a dynamic component warns at its original site and preserves static renders", () => {
  using p = vueProject(dynamicFiles);
  const graph = report<GraphReport>(p.path, "-graph", optIn);
  const renders = graph.edges.filter(e => e.from === "file:" + controls && e.kind === "RENDERS");
  assert.deepEqual(renders.flatMap(e => e.evidence.map(s => [s.line, s.column])), [[13, 4], [14, 4], [14, 13]]);
  const issue = checkLimitation(graph, controls, /dynamic|runtime|:is\b/i);
  assert.equal(issue.line, 19);
  const line = dynamicFiles[controls].split("\n")[18];
  assert.ok(issue.column && issue.column >= 3 && issue.column <= line.length);
});

test("CM-DIAGNOSTICS / Component and shorthand :is distinguish runtime choices from static renders", () => {
  const source = (choice: string) => `<script setup lang="ts">
import Badge from "./Badge.vue"
const is = ${choice}
</script>
<template>
  <Component :is="is" />
  <component :is />
  <Badge />
</template>`;
  using p = vueProject({
    "tsconfig.json": files["tsconfig.json"], "package.json": files["package.json"], [badge]: files[badge],
    [controls]: source('Math.random() > 0.5 ? Badge : "div"'), [card]: source("Badge"),
  });
  assert.equal(compiler(p.path, 0), "");
  const graph = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(graph.diagnostics?.map(d => [d.file, d.code, d.severity, d.line, d.column]), [
    [controls, "VUE_DYNAMIC_COMPONENT", "warning", 6, 19], [controls, "VUE_DYNAMIC_COMPONENT", "warning", 7, 15],
  ]);
  const renders = (file: string) => graph.edges.filter(e =>
    e.from === "file:" + file && e.kind === "RENDERS" && e.to === "file:" + badge)
    .flatMap(e => e.evidence.map(s => [s.line, s.column]));
  assert.deepEqual(renders(controls), [[8, 4]]);
  assert.deepEqual(renders(card), [[6, 19], [7, 15], [8, 4]]);
});

test("CM-DIAGNOSTICS / external Vue templates warn at src without affecting inline templates", () => {
  const setup = '<script setup lang="ts">\nimport Badge from "./Badge.vue"\n</script>\n';
  using p = vueProject({
    "tsconfig.json": files["tsconfig.json"], "package.json": files["package.json"], [badge]: files[badge],
    [card]: setup + '<template src="./body.html"></template>', "src/body.html": "<Badge />",
    [controls]: setup + '<template data-src="example"><Badge /></template>',
  });
  const impact = report<Impact>(p.path, "-impact", "-symbol", "file:" + badge, "-edge-kind", "RENDERS", optIn);
  assert.deepEqual(impact.dependents.map(d => d.id), ["file:" + controls]);
  const issue = checkLimitation(impact, card, /external.*template/i);
  assert.deepEqual([issue.code, issue.line, issue.column], ["VUE_UNSUPPORTED_TEMPLATE", 4, 11]);
  assert.deepEqual(report<Selection>(p.path, "-tests", "-symbol", "file:" + badge, optIn).diagnostics, [issue]);
});

test("CM-DIAGNOSTICS / a statically resolved :is target needs no coverage warning", () => {
  using p = vueProject({
    ...dynamicFiles, [controls]: dynamicFiles[controls].replace("active ? Badge : Toolbar", "Badge"),
  });
  const graph = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(graph.diagnostics ?? [], []);
  const render = graph.edges.find(e => e.from === "file:" + controls && e.to === "file:" + badge && e.kind === "RENDERS");
  assert.deepEqual(render?.evidence.map(s => [s.line, s.column]), [[13, 4], [19, 19]]);
});

test("CM-DIAGNOSTICS / invalid and unsupported Vue blocks identify the affected original sources", () => {
  using p = vueProject({
    "tsconfig.json": files["tsconfig.json"],
    "package.json": files["package.json"],
    "src/Broken.vue": "<template>\n   <span></template>",
    "src/Script.vue": "<script>const thing = 1</script>",
    "src/Template.vue": '<template lang="pug">\n span hello\n</template>',
  });
  const graph = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(graph.diagnostics?.map(d => [d.file, d.line, d.column, d.severity, d.code]).sort(), [
    ["src/Broken.vue", 2, 4, "warning", "VUE_PARSE_ERROR"],
    ["src/Script.vue", 1, 9, "warning", "VUE_UNSUPPORTED_SCRIPT"],
    ["src/Template.vue", 1, 22, "warning", "VUE_UNSUPPORTED_TEMPLATE"],
  ]);
});

for (const command of ["impact", "tests"]) {
  test(`CM-DIAGNOSTICS / the ${command} report exposes unresolved dynamic Vue coverage`, () => {
    using p = vueProject(dynamicFiles);
    const result = report<ProjectReportMetadata>(p.path, "-" + command, "-symbol", "file:" + badge, optIn);
    const issue = checkLimitation(result, controls, /dynamic|runtime|:is\b/i);
    assert.equal(issue.line, 19);
  });

  test(`CM-DIAGNOSTICS / the ${command} report identifies an unavailable mapper at its configuration entry`, () => {
    using p = coverageProject("unavailable");
    const result = invoke(p.dir, "-" + command, "-symbol", id, optIn);
    assert.deepEqual(p.events(), []);
    if (result.status === 1) {
      assert.match(result.stderr, /tsconfig\.json\(1,177\): error TS18075: .*missing-mapper/);
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    const { diagnostics }: ProjectReportMetadata = JSON.parse(result.stdout);
    assert.deepEqual(diagnostics?.map(d => [d.file, d.line, d.column, d.code]), [["tsconfig.json", 1, 177, "TS18075"]]);
    assert.match(diagnostics[0].message, /missing-mapper/);
  });
}

for (const mode of ["disabled", "crash", "missing mappings"] as const) {
  test(`CM-DIAGNOSTICS / native impact and test reports retain evidence and disclose mapper limitations (${mode})`, () => {
    using p = coverageProject(mode);
    const args = ["-symbol", id, ...(mode === "disabled" ? [] : [optIn])];
    const impact = report<Impact>(p.dir, "-impact", ...args);
    const selected = report<Selection>(p.dir, "-tests", ...args);
    assert.deepEqual(impact.dependents.map(d => d.id), ["file:" + suite]);
    assert.deepEqual(selected.tests.map(t => [t.file, t.reasons[0].targetId]), [[suite, id]]);
    assert.deepEqual(selected.diagnostics, impact.diagnostics);
    if (mode === "missing mappings") {
      checkLimitation(impact, panel, /mapping|span map|source map/i);
    } else if (mode === "disabled") {
      assert.deepEqual(p.events(), []);
      assert.deepEqual(impact.diagnostics?.map(d => [d.file, d.line, d.column, d.code]), [["tsconfig.json", 1, 148, "TS18068"]]);
      assert.match(impact.diagnostics[0].message, /incomplete.*-run-external-code/i);
    } else {
      assert.ok(p.transforms().some(t => t.file === panel));
      assert.deepEqual(impact.diagnostics, [
        error(panel, 1, 1, "TS18069", "The content mapper 'panel-mapper' failed to transform this file."),
      ]);
    }
  });
}

test("CM-DIAGNOSTICS / mapping only the import cannot hide an unmapped copied function", () => {
  using full = copiedStatements("full");
  using partial = copiedStatements("import only");
  const args = ["-symbol", id, optIn];
  const complete = report<Selection>(full.dir, "-tests", ...args);
  // The omitted comment repeats the function verbatim. Its code is already covered.
  assert.deepEqual(complete.diagnostics ?? [], []);
  assert.deepEqual(complete.tests.map(t => t.file), [suite, "src/card.test.ts"]);
  const selected = report<Selection>(partial.dir, "-tests", ...args);
  assert.deepEqual(selected.tests.map(t => t.file), [suite]);
  const issue = checkLimitation(selected, panel, /mapping/i);
  assert.equal(issue.code, "MISSING_SOURCE_MAPPING");
  assert.deepEqual(report<Impact>(partial.dir, "-impact", ...args).diagnostics, [issue]);
  checkMapper(report<Inspection>(partial.dir, "-inspect", optIn), "panel-mapper", "failed", [], [panel]);
  const experiment = invoke(partial.dir, "-experiment", ...args, "-parameters", "value: string");
  assert.equal(experiment.status, 1);
  assert.match(experiment.stderr, /incomplete mapper coverage/i);
});

test("CM-DIAGNOSTICS / a copied function body requires coverage in at least one projection", () => {
  using partial = copiedStatements("missing body");
  using supplemental = copiedStatements("supplemental");
  const inspection = report<Inspection>(partial.dir, "-inspect", optIn);
  assert.deepEqual(inspection.diagnostics?.map(d => [d.file, d.code]), [[panel, "MISSING_SOURCE_MAPPING"]]);
  const covered = report<Inspection>(supplemental.dir, "-inspect", optIn);
  assert.deepEqual(covered.diagnostics ?? [], []);
  checkMapper(covered, "panel-mapper", "active", [panel], []);
});

test("CM-DIAGNOSTICS / failed startup rejects an experiment instead of returning an empty delta", () => {
  using p = project(failedStartup);
  const path = join(p.dir, "src/money.ts");
  const original = readFileSync(path, "utf8");
  const result = invoke(p.dir, "-experiment", "-symbol", id, "-parameters", "value: string", optIn);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /panel-mapper/);
  assert.match(result.stderr, /coverage|initializ|TS18099/i);
});

test("CM-DIAGNOSTICS / Git test selection discloses a mapper present only in the working tree", () => {
  using p = project({ [panel]: valid, "tsconfig.json": JSON.stringify({ compilerOptions: config.compilerOptions, include: config.include }) });
  commitBaseline(p.dir);
  writeFileSync(join(p.dir, "tsconfig.json"), JSON.stringify(config));
  const result = invoke(p.dir, "-tests", optIn);
  if (result.status === 1) {
    assert.match(result.stderr, /mapper/i);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  const { diagnostics, warnings } = JSON.parse(result.stdout);
  const messages = [...warnings, ...[...diagnostics.baseline, ...diagnostics.head].map((d: ProjectDiagnostic) => d.message)];
  assert.ok(messages.some(message => /mapper/i.test(message) && /differ|chang|inconsistent|compar|incomplete/i.test(message)),
    JSON.stringify(messages));
});

test("CM-DIAGNOSTICS / disabled Git comparisons disclose changed options even without eligible files", () => {
  const settings = (mode: string) => JSON.stringify({
    ...config, include: ["src/*.ts"], contentMappers: [{ package: "panel-mapper", options: { mode } }],
  });
  using p = project({ "tsconfig.json": settings("first") });
  commitBaseline(p.dir);
  writeFileSync(join(p.dir, "tsconfig.json"), settings("second"));
  const diff = report<{ diagnostics: { head: ProjectDiagnostic[] } }>(p.dir, "-diff");
  assert.ok(diff.diagnostics.head.some(d => d.severity === "warning" && /mapper.*differ/i.test(d.message)));
  assert.deepEqual(p.events(), []);
});

test("CM-REGRESSION / clean native impact and test reports remain unchanged without mapper metadata", () => {
  using p = coverageProject("native");
  const impact = report<Impact>(p.dir, "-impact", "-symbol", id);
  const selected = report<Selection>(p.dir, "-tests", "-symbol", id);
  assert.deepEqual(impact.dependents.map(d => d.id), ["file:" + suite]);
  assert.deepEqual(selected.tests.map(t => t.file), [suite]);
  assert.deepEqual(selected.warnings, []);
  for (const result of [impact, selected]) {
    assert.ok(!("diagnostics" in result) && !("contentMappers" in result));
  }
  assert.deepEqual(report(p.dir, "-impact", "-symbol", id, optIn), impact);
  assert.deepEqual(report(p.dir, "-tests", "-symbol", id, optIn), selected);
  assert.deepEqual(p.events(), []);
});
