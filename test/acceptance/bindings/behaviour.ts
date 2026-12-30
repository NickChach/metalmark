import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphReport } from "../../../src/reporting.ts";
import { snapshotFixture } from "../../fixtures/snapshot-fixture.ts";
import { fn, symbol, userFunction } from "../phase-ii/fixtures/experiment-case.ts";
import { createProjectPair, runBuiltProjectCommand, runCompiler } from "../phase-ii/project.ts";

const consumer = `import { getUser as fetch } from './user';
import * as users from './user';
import * as other from './other';
type Lookup = (typeof users)['getUser'];
let local: Lookup;
const { getUser: named } = users;
([{ api: { ['getUser']: local } }] = [{ api: users }]);
export const refs = [fetch, users['getUser'], named, local, other['getUser']];
({ getUser: local } = other);`;

const edit = {
  baseline: { "app.ts": consumer, "user.ts": fn, "other.ts": fn },
  modified: {
    "user.ts": fn.replace("getUser", "findUser"),
    "app.ts": `import { findUser as fetch } from './user';
import * as users from './user';
import * as other from './other';
type Lookup = (typeof users)["findUser"];
let local: Lookup;
const { findUser: named } = users;
([{ api: { ["findUser"]: local } }] = [{ api: users }]);
export const refs = [fetch, users["findUser"], named, local, other['getUser']];
({ getUser: local } = other);`,
  },
  args: [...symbol, "--rename", "findUser", "--mode", "coordinated", "--include-graph"],
};

function graph(cwd: string): GraphReport {
  const result = runBuiltProjectCommand(cwd, "graph");
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("references distinguish aliases, indexed accesses and destructured keys by declaration", () => {
  using project = createProjectPair(edit);
  const { edges } = graph(project.before);
  const sites = (id: string) => edges.filter(edge => edge.kind === "REFERENCES" && edge.to === id)
    .flatMap(edge => edge.evidence.map(site => [edge.from, site.line, site.column]));
  assert.deepEqual(sites(userFunction), [
    ["file:app.ts", 7, 13],
    ["variable:app.ts#named", 6, 9],
    ["variable:app.ts#refs", 8, 22],
    ["variable:app.ts#refs", 8, 29],
  ]);
  assert.deepEqual(sites("function:other.ts#getUser"), [
    ["file:app.ts", 9, 4],
    ["variable:app.ts#refs", 8, 61],
  ]);
});

test("coordinated rename matches a manual edit and preserves unrelated bindings", () => {
  using project = createProjectPair(edit);
  for (const cwd of [project.before, project.after]) {
    const compiler = runCompiler(cwd);
    assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
  }
  const disk = snapshotFixture(project.before);
  const result = runBuiltProjectCommand(project.before, "experiment", edit.args);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.introducedDiagnostics, []);
  assert.deepEqual(report.resolvedDiagnostics, []);
  assert.deepEqual(report.graph, { ...graph(project.after), configPath: project.configPath });
  assert.deepEqual(snapshotFixture(project.before), disk);
});
