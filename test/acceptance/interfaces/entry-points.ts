import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/reporting.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { daggerwing } from "../daggerwing.ts";

// Independent of the policy under test. Sharing an interface does not grant a new dependency.
const consumers: Record<string, string[]> = {
  graph: ["project", "analysis", "changes", "experiments", "reporting", "dashboard", "cli"],
  project: ["analysis", "changes", "experiments", "reporting", "dashboard", "cli"],
  analysis: ["changes", "experiments", "reporting", "dashboard", "cli"],
  changes: ["reporting", "dashboard", "cli"],
  experiments: ["reporting", "cli"],
  reporting: ["dashboard", "cli"],
  dashboard: ["cli"],
  cli: [],
};

interface EntryRule {
  id: string;
  type: string;
  severity?: string;
  from: { all?: boolean; component?: string | string[] };
  interface: string;
}
interface Inspection {
  files: { file: string; scope: string; ownership: { state: string; candidates: string[] } }[];
  interfaces: { id: string; component: string; entryPoints: { file: string; state: string }[] }[];
}

const root = resolve(import.meta.dirname, "../../..");
const policy = JSON.parse(readFileSync(resolve(root, "daggerwing.json"), "utf8"));
const rules = (policy.constraints as EntryRule[]).filter(rule => rule.type === "access-through");
const inspection: Inspection = daggerwing("-inspect");
const files = new Map(inspection.files.map(item => [item.file, item]));

function owner(path: string) {
  const item = files.get(path);
  assert.equal(item?.scope, "governed", path);
  assert.equal(item.ownership.state, "assigned", path);
  assert.equal(item.ownership.candidates.length, 1, path);
  return item.ownership.candidates[0];
}

// Only a component-wide rule protects future files in that consumer.
function entries(source: string, target: string) {
  const applicable = rules.filter(({ from, severity }) => severity !== "warning" && Object.keys(from).length === 1
    && (from.all || (Array.isArray(from.component) ? from.component.includes(source) : from.component === source)));
  return inspection.interfaces.filter(api => api.component === target && applicable.some(rule => rule.interface === api.id));
}

test("strict inspection binds every public module to exactly one owner", () => {
  assert.deepEqual(Object.keys(policy.components).sort(), Object.keys(consumers).sort());
  assert.deepEqual(inspection.interfaces.map(api => api.id).sort(), Object.keys(policy.interfaces).sort());
  for (const api of inspection.interfaces) {
    assert.ok(api.entryPoints.length, api.id);
    for (const { file, state } of api.entryPoints) {
      assert.equal(state, "bound", file);
      assert.equal(owner(file), api.component, file);
    }
  }
});

function publicModules(source: string, target: string) {
  const interfaces = entries(source, target);
  const modules = new Set(interfaces[0]?.entryPoints.map(point => point.file));
  for (const api of interfaces.slice(1)) {
    for (const file of modules) {
      if (!api.entryPoints.some(point => point.file === file)) modules.delete(file);
    }
  }
  return modules;
}

test("architecture documentation matches public modules and permitted consumers", () => {
  const documented = new Map<string, string[]>();
  for (const path of globSync(["*.md", "docs/**/*.md"], { cwd: root })) {
    for (const row of readFileSync(resolve(root, path), "utf8").split("\n")) {
      const [target, file, sources] = row.trim().replace(/^\|/, "").replaceAll("`", "").split("|").map(cell => cell.trim());
      if (!Object.hasOwn(consumers, target) || !(file?.startsWith("src/") || file === "none")) continue;
      assert.ok(sources, row);
      const key = target + " " + file;
      assert.ok(!documented.has(key), "Duplicate public module " + key);
      documented.set(key, sources === "none" ? [] : sources.split(",").map(source => source.trim()).sort());
    }
  }
  const expected = new Map<string, string[]>([["cli none", []]]);
  for (const { component, entryPoints } of inspection.interfaces) {
    for (const { file } of entryPoints) {
      const allowed = consumers[component].filter(source => publicModules(source, component).has(file));
      assert.ok(allowed.length, "No permitted consumer for " + file);
      expected.set(component + " " + file, allowed.sort());
    }
  }
  assert.deepEqual(documented, expected);
});

test("each reusable component declares public modules for its consumers", () => {
  const missing = [];
  for (const [target, sources] of Object.entries(consumers)) {
    for (const source of sources) {
      if (!publicModules(source, target).size) missing.push(source + " -> " + target);
    }
  }
  assert.deepEqual(missing, []);
});

test("Project enters Graph only through source identity", () => {
  const identity = entries("project", "graph").find(api => api.id === "source-identity");
  assert.deepEqual(identity?.entryPoints, [{ file: "src/graph/source-identity.ts", state: "bound" }]);
});

test("dashboard server and reporting retain their single entry points", () => {
  for (const [target, file] of [["dashboard", "src/dashboard/server.ts"], ["reporting", "src/reporting.ts"]]) {
    const modules = inspection.interfaces.filter(api => api.component === target).flatMap(api => api.entryPoints);
    assert.deepEqual(modules, [{ file, state: "bound" }]);
    for (const source of consumers[target]) assert.equal(entries(source, target).length, 1, source);
  }
});

const result = runCli(resolve(root, "dist/cli.js"), root, ["graph", "--project", "tsconfig.json"], 120_000);
assert.equal(result.status, 0, result.stderr);
const graph: GraphReport = JSON.parse(result.stdout);
const imports = graph.edges.filter(edge => edge.kind === "IMPORTS" && edge.to.startsWith("file:src/"));

test("the CLI has no public interface or incoming imports", () => {
  assert.equal(owner("src/cli.ts"), "cli");
  assert.ok(imports.some(edge => edge.from === "file:src/cli.ts"));
  assert.deepEqual(inspection.interfaces.filter(api => api.component === "cli"), []);
  assert.deepEqual(imports.filter(edge => owner(edge.to.slice(5)) === "cli" && owner(edge.from.slice(5)) !== "cli"), []);
});

test("all cross-component imports use permitted public modules", () => {
  const violations = [];
  for (const { from, to } of imports) {
    const source = owner(from.slice(5));
    const file = to.slice(5);
    const target = owner(file);
    if (source === target) continue;
    if (!consumers[target].includes(source) || !publicModules(source, target).has(file)) {
      violations.push(from + " -> " + to);
    }
  }
  assert.deepEqual(violations, []);
});

test("strict checking enforces every entry rule with complete coverage", () => {
  const check = daggerwing("-check");
  assert.deepEqual(check.findings, []);
  assert.ok(rules.length);
  for (const rule of rules) {
    const result = check.results.find((item: { constraint: string }) => item.constraint === rule.id);
    assert.equal(result?.status, "satisfied", rule.id);
    assert.equal(result.coverage, "complete", rule.id);
  }
});
