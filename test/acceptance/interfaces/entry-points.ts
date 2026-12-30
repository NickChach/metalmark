import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/reporting.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { daggerwing } from "../daggerwing.ts";

// Independent of the policy under test. Sharing an interface does not grant a new dependency.
const consumers: Record<string, string[]> = {
  graph: ["project", "analysis", "changes", "experiments", "reporting", "application", "dashboard", "cli"],
  project: ["analysis", "changes", "experiments", "reporting", "application", "dashboard", "cli"],
  analysis: ["changes", "experiments", "reporting", "application", "dashboard", "cli"],
  changes: ["reporting", "application", "dashboard", "cli"],
  experiments: ["reporting", "cli"],
  reporting: ["application", "dashboard", "cli"],
  application: ["dashboard", "cli"],
  dashboard: ["cli"],
  cli: [],
};

interface Selector {
  all?: boolean;
  component?: string | string[];
  package?: string | string[];
}

interface EntryRule {
  id: string;
  type: string;
  severity?: string;
  from: Selector;
  interface: string;
}
interface DependencyRule {
  id: string;
  type: "allow-only" | "forbid";
  severity?: string;
  scope?: string;
  from: Selector;
  to: Selector;
  relationships?: unknown[];
}

interface Inspection {
  files: { file: string; scope: string; ownership: { state: string; candidates: string[] } }[];
  interfaces: { id: string; component: string; entryPoints: { file: string; state: string }[] }[];
}

const root = resolve(import.meta.dirname, "../../..");
const policy = JSON.parse(readFileSync(resolve(root, "daggerwing.json"), "utf8"));
const rules = (policy.constraints as EntryRule[]).filter(rule => rule.type === "access-through");
const dependencies = (policy.constraints as DependencyRule[]).filter(rule =>
  rule.type === "allow-only" || rule.type === "forbid");
const inspection: Inspection = daggerwing("-inspect");
const files = new Map(inspection.files.map(item => [item.file, item]));

function owner(path: string) {
  const item = files.get(path);
  assert.equal(item?.scope, "governed", path);
  assert.equal(item.ownership.state, "assigned", path);
  assert.equal(item.ownership.candidates.length, 1, path);
  return item.ownership.candidates[0];
}

// Model only the whole-component import rules used here. Fail visibly on narrower selectors.
function matches(selector: Selector, component: string) {
  assert.ok(Object.keys(selector).length === 1 && (selector.all || selector.component),
    "Unsupported component selector " + JSON.stringify(selector));
  return selector.all || (Array.isArray(selector.component)
    ? selector.component.includes(component) : selector.component === component);
}

function permittedConsumers(target: string, constraints = dependencies) {
  return Object.keys(policy.components).filter(source => source !== target && constraints.every(rule => {
    if (rule.severity === "warning" || rule.scope === "internal" || rule.scope === "external") return true;
    if (rule.type === "forbid" && rule.to.package) return true;
    if (!matches(rule.from, source)) return true;
    assert.ok(!rule.relationships || rule.relationships.includes("IMPORTS"), "Check import coverage of " + rule.id);
    return rule.type === "allow-only" ? matches(rule.to, target) : !matches(rule.to, target);
  }));
}

function entries(source: string, target: string) {
  if (!permittedConsumers(target).includes(source)) return [];
  const applicable = rules.filter(rule => rule.severity !== "warning" && matches(rule.from, source));
  return inspection.interfaces.filter(api => api.component === target && applicable.some(rule => rule.interface === api.id));
}

function checkConsumers(constraints = dependencies) {
  for (const [target, expected] of Object.entries(consumers)) {
    assert.deepEqual(new Set(permittedConsumers(target, constraints)), new Set(expected), "Consumers of " + target);
  }
}

function checkDescription(id: string, description: string) {
  const match = /^Available to ([^.]+)\. \S/.exec(description);
  assert.ok(match, "Missing consumer list or purpose for " + id);
  const api = inspection.interfaces.find(item => item.id === id);
  assert.ok(api, id);
  const sources = permittedConsumers(api.component).filter(source =>
    entries(source, api.component).includes(api) && publicModules(source, api.component).size > 0);
  assert.deepEqual(match[1].split(", ").sort(), sources.sort(), "Documented consumers of " + id);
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
  // Check the documented policy against the intended access, including modules shared by two interfaces.
  const expected = new Map<string, string[]>([
    ["src/graph/source-identity.ts", consumers.graph],
    ["src/graph.ts", ["analysis", "changes", "experiments", "reporting", "application", "cli"]],
    ["src/project.ts", consumers.project],
    ["src/project/compiler.ts", ["analysis", "changes", "experiments"]],
    ["src/analysis.ts", consumers.analysis],
    ["src/analysis/semantics.ts", ["experiments"]],
    ["src/changes.ts", consumers.changes],
    ["src/experiments.ts", consumers.experiments],
    ["src/reporting.ts", consumers.reporting],
    ["src/application.ts", consumers.application],
    ["src/dashboard/server.ts", consumers.dashboard],
  ]);
  const actual = new Map<string, string[]>();
  for (const { id, component, entryPoints } of inspection.interfaces) {
    checkDescription(id, policy.interfaces[id].description);
    for (const { file } of entryPoints) {
      actual.set(file, permittedConsumers(component).filter(source => publicModules(source, component).has(file)));
    }
  }
  assert.deepEqual(actual, expected);
  assert.match(policy.components.cli.description, /no incoming dependencies/i);
});

test("each reusable component declares public modules for its consumers", () => {
  checkConsumers();
  const missing = [];
  for (const [target, sources] of Object.entries(consumers)) {
    for (const source of sources) {
      if (!publicModules(source, target).size) missing.push(source + " -> " + target);
    }
  }
  assert.deepEqual(missing, []);
});

test("rejects unused Dashboard access to Experiments", () => {
  const widened = structuredClone(dependencies);
  const dashboard = widened.find(rule => rule.id === "dashboard-dependencies");
  assert.ok(Array.isArray(dashboard?.to.component));
  dashboard.to.component.push("experiments");
  assert.throws(() => checkConsumers(widened), /Consumers of experiments/);
});

test("rejects missing and incorrect documented consumers", () => {
  assert.throws(() => checkDescription("experiments", "Dashboard is the only permitted consumer."), /Missing consumer list/);
  assert.throws(() => checkDescription("experiments", "Available to dashboard. Provides edits."), /Documented consumers/);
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

interface CycleRule {
  id: string;
  type: string;
  severity?: string;
  components?: string[];
  relationships?: unknown[];
}

const cycles: CycleRule[] = policy.constraints.filter((rule: CycleRule) => rule.type === "acyclic");

function checkCycleRule(rules: CycleRule[]) {
  assert.deepEqual(rules.map(rule => rule.id), ["component-acyclicity"]);
  const [rule] = rules;
  assert.equal(rule.components, undefined, "Cycle detection must cover all components");
  assert.equal(rule.severity ?? "error", "error", "Cycles must be errors");
  assert.equal(rule.relationships, undefined, rule.id);
}

test("the policy validates and preserves default dependency and cycle relationships", () => {
  assert.equal(daggerwing("-validate").status, "success");
  checkCycleRule(cycles);
  for (const rule of dependencies) {
    if (rule.scope === "cross-component") assert.equal(rule.relationships, undefined, rule.id);
  }
});

test("rejects restricted or warning-only cycle detection", () => {
  assert.throws(() => checkCycleRule([{ ...cycles[0], components: ["graph", "project"] }]), /cover all components/);
  assert.throws(() => checkCycleRule([{ ...cycles[0], severity: "warning" }]), /Cycles must be errors/);
});

const check = daggerwing("-check");

test("strict checking stays within the MET-31 coverage baseline", () => {
  // e131c3e. Improvements are allowed. The cycle rule also sees the two groups of unresolved calls.
  const baseline = new Map([
    ["analysis-dependencies", 109],
    ["change-and-experiment-dependencies", 8],
    ["component-acyclicity", 117],
  ]);
  assert.deepEqual(check.findings, []);
  for (const result of check.results) {
    if (result.coverage === "complete") {
      assert.equal(result.status, "satisfied", result.constraint);
      continue;
    }
    const limit = baseline.get(result.constraint);
    assert.ok(limit, "New coverage gap in " + result.constraint);
    assert.equal(result.status, "indeterminate", result.constraint);
    assert.ok(result.unresolved.length <= limit, result.constraint + " unresolved sites: " + result.unresolved.length);
    for (const site of result.unresolved) assert.equal(site.kind, "CALLS", result.constraint);
  }
});

test("strict checking enforces every entry rule with complete coverage", () => {
  assert.ok(rules.length);
  for (const rule of rules) {
    const result = check.results.find((item: { constraint: string }) => item.constraint === rule.id);
    assert.equal(result?.status, "satisfied", rule.id);
    assert.equal(result.coverage, "complete", rule.id);
  }
});
