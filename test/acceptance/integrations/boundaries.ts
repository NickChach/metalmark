import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/reporting.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { runDaggerwing } from "../daggerwing.ts";
import { report } from "../content-mappers/project.ts";

const root = resolve(import.meta.dirname, "../../..");
const names = ["mdx", "vue", "electron"];
const rules = ["integration-entry", ...names.map(name => name + "-independence")];
const shared = "src/analysis/graph/pipeline.ts";
const entry = (name: string) => "src/analysis/frameworks/" + name + ".ts";
const helper = (name: string) => "src/analysis/frameworks/" + name + "/private.ts";

interface Finding {
  constraint: string;
  relationship: string;
  target: { file: string };
  evidence: { file: string; line: number }[];
}

function checkFixture(negative: boolean) {
  using dir = createTempDirectory("integration-rules");
  const files: Record<string, string> = {
    "daggerwing.json": readFileSync(resolve(root, "daggerwing.json"), "utf8"),
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "nodenext", types: [] }, include: ["src"] }),
    "package.json": '{"type":"module"}',
    "src/analysis.ts": "export {};",
    "src/analysis/semantics.ts": "export {};",
    "src/analysis/common.ts": "export {};",
  };
  const expected: string[] = [];
  function connect(from: string, to: string, rule?: string) {
    if (rule && !negative) return;
    const source = files[from] ?? "";
    const path = relative(dirname(from), to).replace(/\.ts$/, ".js");
    const specifier = path.startsWith(".") ? path : "./" + path;
    const line = source.split("\n").length;
    const statements = rule ? ["import ", "export type { T as T" + line + " } from "] : ["import "];
    files[from] = source + statements.map(prefix => prefix + JSON.stringify(specifier) + ";\n").join("");
    if (rule) {
      for (const index of statements.keys()) expected.push(`${rule} IMPORTS ${from}:${line + index} -> ${to}`);
    }
  }
  for (const name of names) {
    files[entry(name)] = files[helper(name)] = "export type T = number;\n";
    connect(shared, entry(name));
    connect(entry(name), helper(name));
    connect(helper(name), "src/analysis/common.ts");
    connect(shared, helper(name), "integration-entry");
    for (const other of names.filter(other => other !== name)) {
      connect(entry(name), entry(other), name + "-independence");
      connect(helper(name), helper(other), name + "-independence");
    }
  }
  writeFixtureFiles(dir.path, files);
  const { status, report: result, stderr } = runDaggerwing("-check", dir.path);
  assert.equal(status, negative ? 1 : 0, JSON.stringify(result.diagnostics) + stderr);
  const actual = result.findings.flatMap(({ constraint, relationship, target, evidence }: Finding) =>
    evidence.map(({ file, line }) => `${constraint} ${relationship} ${file}:${line} -> ${target.file}`));
  assert.deepEqual(actual.sort(), expected.sort());
  for (const id of rules) {
    const rule = result.results.find((item: { constraint: string }) => item.constraint === id);
    assert.equal(rule?.coverage, "complete", id);
    assert.equal(rule.status, negative ? "violated" : "satisfied", id);
    assert.equal(rule.severity, "error", id);
  }
}

test("shared analysis can use integration entry points and integrations can use their own helpers", () => checkFixture(false));
test("private imports and dependencies between integrations fail at their source sites", () => checkFixture(true));

test("the analyser satisfies all four integration rules with complete coverage", () => {
  const { status, report: result } = runDaggerwing("-check");
  assert.ok(result.results, JSON.stringify(result.diagnostics));
  assert.deepEqual(result.findings.map((item: Finding) =>
    [item.constraint, item.evidence[0].file, item.target.file]), []);
  assert.ok(status === 0 || status === 3, result.status);
  for (const id of rules) {
    const rule = result.results.find((item: { constraint: string }) => item.constraint === id);
    assert.equal(rule?.coverage, "complete", id);
    assert.equal(rule.status, "satisfied", id);
  }
});

test("shared analysis calls each integration through a dedicated operation", () => {
  const { edges } = report<GraphReport>(root, "-graph", "-project", "tsconfig.json");
  // A re-export alone still resolves the call to the original private declaration.
  const integration = /^src\/analysis\/(frameworks\/(mdx|vue|electron)(\.ts|\/)|mdx\/|relationships\/electron-)/;
  const calls = edges.filter(edge => edge.kind === "CALLS" && edge.evidence.some(site =>
    site.file.startsWith("src/analysis/") && !integration.test(site.file)
    && !site.file.startsWith("src/analysis/git/") && site.file !== "src/analysis/test-prioritisation.ts"));
  assert.deepEqual(names.filter(name => !calls.some(edge => edge.to.includes(":" + entry(name) + "#"))), [],
    "Missing calls to integration operations");
});
