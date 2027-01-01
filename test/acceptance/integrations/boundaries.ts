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

const graphModule = "src/analysis/graph/typescript-graph.ts";
const mappingModule = "src/analysis/source-mapping/mapped-relationships.ts";
const mdxCollector = "function:" + entry("mdx") + "#collectWithMdx";

function requireCall(edges: GraphReport["edges"], from: string, to: string) {
  assert.ok(edges.some(edge => edge.kind === "CALLS" && edge.from === "function:" + from && edge.to === to),
    "Missing delegation from " + from + " to " + to);
}

function checkMdx(edges: GraphReport["edges"]) {
  requireCall(edges, graphModule + "#assembleGraph", mdxCollector);
  // A public re-export can still expose a private transformation to the orchestrator.
  assert.deepEqual(edges.filter(edge => edge.kind === "CALLS" && edge.evidence.some(site => site.file === graphModule)
    && /^function:src\/analysis\/(frameworks\/)?mdx\//.test(edge.to)).map(edge => edge.to), []);
}

const analysis = report<GraphReport>(root, "-graph", "-project", "tsconfig.json");

test("shared analysis calls each integration through a dedicated operation", () => {
  checkMdx(analysis.edges);
  requireCall(analysis.edges, "src/analysis/source-mapping/relationship-projection.ts#projectRelationships",
    "function:" + entry("vue") + "#reconcileVueRelationships");
  const ownership = "function:" + entry("electron") + "#withIpcOwnership";
  requireCall(analysis.edges, "src/analysis/graph/graph-inputs.ts#collectGraphInputs", ownership);
  requireCall(analysis.edges, "src/analysis/relationships/calls/typescript-calls.ts#resolveTypeScriptCalls", ownership);
});

test("mapped handler relocation belongs to Electron without a reverse mapper import", () => {
  requireCall(analysis.edges, mappingModule + "#mappedModules", "function:" + entry("electron") + "#relocateIpcHandlers");
  assert.deepEqual(analysis.edges.filter(edge => edge.kind === "IMPORTS"
    && edge.from === "file:" + entry("electron") && edge.to === "file:" + mappingModule), []);
});

test("MDX helpers and re-exports cannot substitute for source preparation", () => {
  using dir = createTempDirectory("mdx-delegation");
  writeFixtureFiles(dir.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "nodenext", types: [] }, include: ["src"] }),
    "package.json": '{"type":"module"}',
    "src/analysis/mdx/mdx-documents.ts": "export function collectMdxDocuments() { return []; }",
    [entry("mdx")]: [
      'export { collectMdxDocuments } from "../mdx/mdx-documents.js";',
      "export function hasMdxInput() { return true; }",
    ].join("\n"),
    [graphModule]: [
      'import { collectMdxDocuments, hasMdxInput } from "../frameworks/mdx.js";',
      "export function assembleGraph() { return collectMdxDocuments(); }",
      "export function mergeGraphDiagnostics() { return hasMdxInput(); }",
    ].join("\n"),
  });
  const { edges } = report<GraphReport>(dir.path, "-graph");
  requireCall(edges, graphModule + "#mergeGraphDiagnostics", "function:" + entry("mdx") + "#hasMdxInput");
  requireCall(edges, graphModule + "#assembleGraph", "function:src/analysis/mdx/mdx-documents.ts#collectMdxDocuments");
  assert.throws(() => checkMdx(edges), /Missing delegation .*#collectWithMdx/);
});

const collector = "src/analysis/graph/graph-inputs.ts";
const mapping = "src/analysis/source-mapping/";
const projection = "function:" + mapping + "relationship-projection.ts#projectRelationships";
const callsModule = "src/analysis/relationships/calls/typescript-calls.ts";

test("graph input collection has no dependency on original-source projection", () => {
  assert.ok(analysis.edges.some(edge => edge.kind === "CALLS" &&
    edge.from.startsWith("function:" + collector + "#") &&
    edge.to === "function:src/analysis/syntax/declaration-syntax.ts#declarationSyntax"),
  "Collect declaration syntax in compiler coordinates");
  const violations = analysis.edges.filter(edge =>
    edge.evidence.some(site => site.file === collector) &&
    (edge.kind === "IMPORTS" || edge.kind === "CALLS") &&
    /^\w+:src\/analysis\/source-mapping\/(relationship-projection|mapped-relationships|mapped-declarations)\.ts(#|$)/.test(edge.to));
  assert.deepEqual(violations.map(edge => [edge.kind, edge.to]), []);
});

test("graph assembly and calls delegate to the same source projection", () => {
  const calls = new Map<string, Set<string>>();
  for (const edge of analysis.edges) {
    if (edge.kind !== "CALLS") continue;
    const targets = calls.get(edge.from) ?? new Set<string>();
    targets.add(edge.to);
    calls.set(edge.from, targets);
  }
  // Allow separate graph and calls entry points. Neither workflow should need
  // to pass through the other or through a collector to reach projection.
  function delegates(from: string) {
    const pending = new Set(["function:" + from]);
    for (const caller of pending) {
      for (const target of calls.get(caller) ?? []) {
        if (target === projection) return true;
        if (target.startsWith("function:" + mapping)) pending.add(target);
      }
    }
    return false;
  }
  requireCall(analysis.edges, graphModule + "#assembleGraph", "function:" + collector + "#collectGraphInputs");
  assert.ok(delegates(callsModule + "#resolveTypeScriptCalls"), "Calls must delegate to source mapping");
  assert.ok(delegates(graphModule + "#assembleGraph"), "Graph assembly must delegate to source mapping independently of collection");
});
