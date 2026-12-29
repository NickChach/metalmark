import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../../fixtures/run-cli.ts";
import { commitBaseline, git } from "../phase-iii/project.ts";
import { checkMapper, config, id, invoke, optIn, panel, project, report, tsc, type Diagnostic, type Inspection } from "./project.ts";

test("CM-SECURITY / compiler control records launch, transform and mapped error", () => {
  using p = project();
  const result = runCli(tsc, p.dir, ["--runExternalCode", "--pretty", "false"], 30_000);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /src\/Card\.panel\(3,14\): error TS2322/);
  assert.equal(p.events()[0]?.method, "launch");
  assert.deepEqual(p.transforms().map(t => t.file), [panel]);
});

test("CM-DIAGNOSTICS / compiler control distinguishes a failed transform from an absent mapper", () => {
  using p = project({ "tsconfig.json": JSON.stringify({
    ...config, contentMappers: [{ package: "panel-mapper", options: { crash: true } }],
  }) });
  const result = runCli(tsc, p.dir, ["--runExternalCode", "--pretty", "false"], 30_000);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /src\/Card\.panel\(1,1\): error TS18069:.*panel-mapper/);
  assert.ok(p.transforms().some(t => t.file === panel));
});

const commands = {
  inspect: ["-inspect"], symbols: ["-symbols"], calls: ["-calls"], graph: ["-graph"],
  impact: ["-impact", "-symbol", id], cycles: ["-cycles"], tests: ["-tests", "-symbol", id],
  "tests Git": ["-tests"], diff: ["-diff"], experiment: ["-experiment", "-symbol", id, "-parameters", "value: string"],
};

for (const [command, args] of Object.entries(commands)) {
  const comparison = command === "diff" || command === "tests Git";
  test("CM-SECURITY / " + command + " defaults to no execution", () => {
    using p = project();
    if (comparison) commitBaseline(p.dir);
    const result = invoke(p.dir, ...args);
    assert.deepEqual(p.events(), []);
    // Experiments may refuse an incomplete comparison. An empty delta alone would conceal the disabled mapper.
    if (command === "experiment" && result.status === 1) {
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /incomplete mapper coverage.*-run-external-code/i);
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    const diagnostics = comparison ? [output.diagnostics.baseline, output.diagnostics.head] : [output.diagnostics];
    for (const entries of diagnostics) {
      assert.ok(entries?.some((d: Diagnostic) => /mapper/i.test(d.message) && /-run-external-code\b/.test(d.message)),
        "Disabled mapper must identify Metalmark's opt-in flag");
    }
  });

  test("CM-CONFIG / " + command + " propagates execution permission", () => {
    using p = project();
    if (comparison) {
      commitBaseline(p.dir);
      // A line shift distinguishes the two compiler views without requiring any new Vue diff semantics.
      const file = join(p.dir, panel);
      writeFileSync(file, "\n" + readFileSync(file, "utf8"));
    }
    const result = invoke(p.dir, ...args, optIn);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(p.transforms().some(t => t.file === panel), "Mapper never transformed Card.panel");
    const output = JSON.parse(result.stdout);
    if (command === "experiment") {
      assert.deepEqual(output.introducedDiagnostics.map((d: Diagnostic) => [d.file, d.code]), [[panel, "TS2345"]]);
      assert.deepEqual(output.resolvedDiagnostics, []);
    } else {
      const views = comparison ? [output.diagnostics.baseline, output.diagnostics.head] : [output.diagnostics];
      for (const [index, entries] of views.entries()) {
        assert.deepEqual(entries.map((d: Diagnostic) => [d.file, d.line, d.code]), [[panel, 3 + index, "TS2322"]]);
      }
    }
  });
}

const mappedFunction = "function:" + panel + "#total";
const mappedSource = "export function total() { return 1 }";

function failingMapperProject() {
  return project({
    [panel]: mappedSource,
    "tsconfig.json": JSON.stringify({ ...config, contentMappers: [{ package: "panel-mapper", options: { crash: true } }] }),
  });
}

test("CM-DIAGNOSTICS / tests retain mapper diagnostics for an unavailable mapped symbol", () => {
  using p = failingMapperProject();
  for (const enabled of [false, true]) {
    const result = invoke(p.dir, "-tests", "-symbol", mappedFunction, ...(enabled ? [optIn] : []));
    assert.equal(result.status, 1);
    assert.ok(result.stdout, result.stderr);
    const { error, diagnostics } = JSON.parse(result.stdout);
    assert.equal(error.code, "UNKNOWN_SYMBOL_ID");
    assert.equal(error.symbolId, mappedFunction);
    if (enabled) {
      assert.ok(diagnostics.some((d: Diagnostic) => d.code === "TS18069" && d.file === panel && d.message.includes("panel-mapper")));
      assert.ok(p.transforms().some(t => t.file === panel));
    } else {
      assert.ok(diagnostics.some((d: Diagnostic) => d.code === "TS18068" && d.message.includes(optIn)));
      assert.deepEqual(p.events(), []);
    }
  }
});

test("CM-DIAGNOSTICS / experiments check mapper coverage before resolving a mapped symbol", () => {
  using p = failingMapperProject();
  const args = ["-experiment", "-symbol", mappedFunction, "-delete-function"];
  const disabled = invoke(p.dir, ...args);
  assert.equal(disabled.status, 1);
  assert.match(disabled.stderr, /incomplete mapper coverage.*-run-external-code/i);
  assert.deepEqual(p.events(), []);
  const failed = invoke(p.dir, ...args, optIn);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /incomplete mapper coverage.*panel-mapper/i);
  assert.ok(p.transforms().some(t => t.file === panel));
  assert.equal(readFileSync(join(p.dir, panel), "utf8"), mappedSource);
});

test("CM-SECURITY / project configuration cannot opt itself in", () => {
  using p = project({ "tsconfig.json": JSON.stringify({ ...config, runExternalCode: true }) });
  const result = invoke(p.dir, "-inspect");
  assert.deepEqual(p.events(), []);
  assert.match(result.stdout + result.stderr, /TS18068|run-external-code|runExternalCode/i);
});

test("CM-SECURITY / a patch cannot introduce a new executable", () => {
  using p = project();
  commitBaseline(p.dir);
  const original = JSON.stringify(config);
  const file = join(p.dir, "tsconfig.json");
  writeFileSync(file, JSON.stringify({ ...config, contentMappers: [{ package: "other-mapper", extensions: [".panel"] }] }));
  const patch = git(p.dir, "diff", "--", "tsconfig.json");
  assert.match(patch, /other-mapper/);
  writeFileSync(file, original);
  writeFileSync(join(p.dir, "change.patch"), patch);
  const result = invoke(p.dir, "-diff", "-patch", "change.patch", optIn);
  assert.ok(!p.events().some(e => e.name === "other-mapper"), "The patch launched a new mapper");
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /content mappers with Git registrations that differ from the local project/i);
});

test("CM-SECURITY / Git rejects changed inherited options before launching either mapper", () => {
  using p = project({ "tsconfig.json": '{"extends":"./base.json"}', "base.json": JSON.stringify(config) });
  commitBaseline(p.dir);
  const file = join(p.dir, "base.json");
  writeFileSync(file, JSON.stringify({ ...config, contentMappers: [{ package: "panel-mapper", options: { changed: true } }] }));
  writeFileSync(join(p.dir, "change.patch"), git(p.dir, "diff", "--", "base.json"));
  writeFileSync(file, JSON.stringify(config));
  const result = invoke(p.dir, "-diff", "-patch", "change.patch", optIn);
  assert.deepEqual(p.events(), []);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /content mappers with Git registrations that differ from the local project/i);
});

test("CM-SECURITY / Git rejects snapshot-provided mapper manifests", () => {
  using p = project();
  commitBaseline(p.dir);
  git(p.dir, "add", "-f", "node_modules/panel-mapper/package.json");
  const result = invoke(p.dir, "-diff", "-head", "INDEX", optIn);
  assert.deepEqual(p.events(), []);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Git comparisons require content mappers registered by package name and locally installed node_modules/i);
});

test("CM-SECURITY / experiments refuse edits to mapped text", () => {
  using p = project({ [panel]: mappedSource });
  const result = invoke(p.dir, "-experiment", "-symbol", mappedFunction, "-delete-function", optIn);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /mapped source/i);
  assert.equal(readFileSync(join(p.dir, panel), "utf8"), mappedSource);
});

test("CM-MDX / imports found only through MDX report disabled and failed mappers", () => {
  using p = project({
    "tsconfig.json": JSON.stringify({ ...config, include: ["src/*.ts"],
      contentMappers: [{ package: "panel-mapper", options: { crash: true } }] }),
    "src/readme.mdx": "import { total } from './Card.panel'\n\n{total}\n",
  });
  assert.deepEqual(report<Inspection>(p.dir, "-inspect").sourceFiles, ["src/money.ts"]);
  const disabled = report<Inspection>(p.dir, "-graph");
  assert.ok(disabled.diagnostics?.some(d => d.code === "TS18068" && d.message.includes("-run-external-code")));
  assert.deepEqual(p.events(), []);
  const failed = report<Inspection>(p.dir, "-graph", optIn);
  assert.ok(failed.diagnostics?.some(d => d.code === "TS18069" && d.file === panel));
  const experiment = invoke(p.dir, ...commands.experiment, optIn);
  assert.equal(experiment.status, 1);
  assert.match(experiment.stderr, /incomplete mapper coverage/i);
});

for (const [scenario, files] of Object.entries<Record<string, string>>({
  missing: { "tsconfig.json": JSON.stringify({ ...config, contentMappers: [{ package: "missing-mapper", extensions: [".panel"] }] }) },
  invalid: { "node_modules/panel-mapper/package.json": JSON.stringify({ name: "panel-mapper", version: "1.2.3" }) },
  crash: { "tsconfig.json": JSON.stringify({ ...config, contentMappers: [{ package: "panel-mapper", options: { crash: true } }] }) },
})) {
  test("CM-DIAGNOSTICS / " + scenario + " cannot look like success", () => {
    using p = project(files);
    const name = scenario === "missing" ? "missing-mapper" : "panel-mapper";
    const result = invoke(p.dir, "-inspect", optIn);
    if (scenario === "crash") assert.ok(p.transforms().some(t => t.file === panel));
    else assert.deepEqual(p.events(), []);
    assert.ok(!existsSync(join(p.dir, "node_modules/missing-mapper")));
    if (result.status === 1 && !result.stdout.trim()) {
      assert.ok(result.stderr.includes(name), result.stderr);
      assert.match(result.stderr, /error|fail|resolve|invalid|missing/i);
      return;
    }
    assert.ok(result.status === 0 || result.status === 1, result.stderr);
    const inspection: Inspection = JSON.parse(result.stdout);
    assert.ok(inspection.diagnostics?.some(d => d.message.includes(name)), "Missing mapper failure diagnostic");
    checkMapper(inspection, name, "failed", [], inspection.sourceFiles.includes(panel) ? [panel] : []);
  });
}

test("CM-REGRESSION / native reports stay identical with opt-in", () => {
  using p = project({ "tsconfig.json": JSON.stringify({ compilerOptions: config.compilerOptions, include: config.include }),
    "src/main.ts": 'import { price } from "./money"\nprice(12)\n' });
  for (const command of ["-inspect", "-graph", "-calls", "-symbols"]) {
    const before = report<Inspection>(p.dir, command);
    assert.equal(before.contentMappers, undefined);
    assert.deepEqual(before.diagnostics ?? [], []);
    if (command === "-inspect") assert.deepEqual(before.sourceFiles, ["src/main.ts", "src/money.ts"]);
    assert.deepEqual(report(p.dir, command, optIn), before);
  }
  assert.deepEqual(p.events(), []);
});
