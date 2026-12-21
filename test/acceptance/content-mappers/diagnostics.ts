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
  card, coverageProject, failedStartup, incompatibleVue, invalidOption, invalidResult, sourceErrors, suite, typeErrors,
} from "./diagnostic-project.ts";
import { checkMapper, config, id, invoke, optIn, panel, project, report, tsc, valid, vueProject, type Inspection } from "./project.ts";
import { badge, controls, dynamicFiles } from "./vue-project.ts";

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

test("CM-DIAGNOSTICS / failed initialisation cannot claim a successful transformation", () => {
  using p = project(failedStartup);
  const inspection = report<Inspection>(p.dir, "-inspect", optIn);
  assert.deepEqual(inspection.diagnostics, [{
    code: "TS18099", severity: "error", message: "The content mapper 'panel-mapper' could not be initialized.",
  }]);
  checkMapper(inspection, "panel-mapper", "failed", [], [panel]);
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
