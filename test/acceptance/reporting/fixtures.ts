import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { commitBaseline, git, project, writeFixtureFiles } from "../phase-iv/project.ts";

const symbol = "function:math.ts#double";
const target = ["-symbol", symbol];

export const scenarios = {
  inspect: ["-inspect"],
  symbols: ["-symbols"],
  calls: ["-calls"],
  "calls-expanded": ["-calls", "-include-unresolved"],
  graph: ["-graph"],
  "graph-expanded": ["-graph", "-include-unresolved"],
  "graph-revision": ["-graph", "-revision", "HEAD"],
  impact: ["-impact", ...target],
  "impact-filtered": ["-impact", ...target, "-edge-kind", "CALLS", "-per-target", "-no-paths"],
  cycles: ["-cycles"],
  tests: ["-tests", ...target],
  "tests-changes": ["-tests"],
  diff: ["-diff"],
  experiment: ["-experiment", ...target, "-delete-function"],
  "experiment-expanded": ["-experiment", ...target, "-delete-function", "-include-graph", "-include-unresolved"],
  "graph-empty": ["-graph"],
  "impact-unknown": ["-impact", ...target],
  "impact-diagnostics": ["-impact", ...target],
};

export type Scenario = keyof typeof scenarios;

export function prepare(directory: string, name: Scenario) {
  if (name === "graph-empty" || name === "impact-unknown") {
    writeFixtureFiles(directory, {
      "tsconfig.json": '{"files":[],"references":[{"path":"./app"}]}',
      "app/tsconfig.json": '{"files":["app.ts"],"compilerOptions":{"composite":true}}',
      "app/app.ts": "export const app = 1;",
    });
    return;
  }
  if (name === "impact-diagnostics") {
    project(directory, { "math.ts": 'import "./missing";\nexport function double() { return 2; }\nconst broken = ;' });
    return;
  }
  project(directory, {
    "math.ts": "export function double(n: number) { return n; }\n",
    "app.test.ts": [
      'import { test } from "node:test";',
      'import { double } from "./math";',
      'test("double", () => double(2));',
    ].join("\n"),
    "node.d.ts": 'declare module "node:test" { export function test(name: string, run: () => void): void; }',
  });
  if (["graph-revision", "diff", "tests-changes"].includes(name)) commitBaseline(directory);
  writeFixtureFiles(directory, { "math.ts": "export function double(n: number) { return n * 2; }\n" });
}

export function expected(directory: string, name: Scenario) {
  const fixture = readFileSync(join(import.meta.dirname, "expected", name + ".json"), "utf8");
  const report = fixture.replaceAll("<project>", JSON.stringify(directory).slice(1, -1))
    .replaceAll("<repository>", basename(directory));
  return name === "graph-revision" ? report.replace("<tree>", git(directory, "rev-parse", "HEAD^{tree}").trim()) : report;
}
