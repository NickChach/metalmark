import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import type { GraphReport } from "../../../src/reporting.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { runDaggerwing } from "../daggerwing.ts";

// Independent expectations. A module public to one consumer can be private to another.
const boundaries: [constraint: string, consumers: string[], allowed: string[], denied: string[]][] = [
  ["project-source-identity", ["project"], ["graph/source-identity"], ["graph", "graph/dependency-graph"]],
  ["dashboard-source-identity", ["dashboard"], ["graph/source-identity"], ["graph", "graph/dependency-graph"]],
  ["graph-entry", ["analysis", "changes", "experiments", "reporting", "application", "cli"],
    ["graph", "graph/source-identity"], ["graph/dependency-graph"]],
  ["project-entry", ["reporting", "application", "dashboard", "cli"], ["project"], ["project/compiler", "project/project-files"]],
  ["project-compiler-entry", ["analysis", "changes", "experiments"],
    ["project", "project/compiler"], ["project/project-files"]],
  ["analysis-entry", ["changes", "reporting", "application", "dashboard", "cli"],
    ["analysis"], ["analysis/semantics", "analysis/relationships/file-relationships"]],
  ["analysis-transformations-entry", ["experiments"],
    ["analysis", "analysis/semantics"], ["analysis/relationships/file-relationships"]],
  ["changes-entry", ["reporting", "application", "dashboard", "cli"], ["changes"], ["analysis/git/git-repository"]],
  ["experiments-entry", ["reporting", "cli"], ["experiments"], ["experiments/typescript-experiments"]],
  ["reporting-entry", ["application", "dashboard", "cli"], ["reporting"], ["reporting/graph"]],
  ["application-entry", ["dashboard", "cli"], ["application"], ["application/workflows"]],
  ["dashboard-entry", ["cli"], ["dashboard/server"], ["dashboard/report-worker"]],
];

interface Finding {
  constraint: string;
  relationship: string;
  target: { file: string };
  evidence: { file: string; line: number; column: number }[];
}

function checkPublicImports(directory: string, expected: string[]) {
  const cli = resolve(import.meta.dirname, "../../../dist/cli.js");
  const result = runCli(cli, directory, ["graph", "--project", "tsconfig.json"], 120_000);
  assert.equal(result.status, 0, result.stderr);
  const graph: GraphReport = JSON.parse(result.stdout);
  const actual = graph.edges.filter(edge => edge.kind === "IMPORTS").flatMap(edge =>
    edge.evidence.map(site => {
      assert.equal(edge.from, "file:" + site.file);
      return `${site.import?.kind} ${site.file}:${site.line}:${site.column} -> ${edge.to}`;
    }));
  assert.deepEqual(actual.sort(), expected.sort(), "Public import evidence differs from the fixture");
}

function checkImports(permitted: boolean, mutate?: (directory: string) => void) {
  using project = mkdtempDisposableSync(join(tmpdir(), "metalmark-interfaces-"));
  function write(file: string, contents: string) {
    const path = join(project.path, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  copyFileSync(resolve(import.meta.dirname, "../../../daggerwing.json"), join(project.path, "daggerwing.json"));
  write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "nodenext", types: [] }, include: ["src/**/*.ts"] }));
  write("package.json", '{"type":"module"}');

  const expectedFindings: string[] = [];
  const expectedImports: string[] = [];
  for (const [constraint, consumers, allowed, denied] of boundaries) {
    // Bind every entry point even in the negative fixture.
    for (const target of [...allowed, ...denied]) {
      write("src/" + target + ".ts", "export const value = 1; export type T = number;");
    }
    for (const consumer of consumers) {
      const directory = consumer === "changes" ? "analysis/git" : consumer;
      for (const [index, target] of (permitted ? allowed : denied).entries()) {
        const file = `src/${directory}/${constraint}-${index}.ts`;
        const specifier = relative(dirname(file), "src/" + target + ".js");
        const lines = ["import { value } from ", "import type { T } from ", "export { value as result } from ",
          "export type { T as Result } from "].map((prefix, i) => {
          const site = `${file}:${i + 1}:${prefix.length + 1}`;
          if (permitted) {
            const kind = prefix.includes(" type ") ? "type-only" : "runtime";
            expectedImports.push(`${kind} ${site} -> file:src/${target}.ts`);
          } else {
            expectedFindings.push(`${constraint} IMPORTS ${site} -> src/${target}.ts`);
          }
          return prefix + JSON.stringify(specifier) + ";";
        });
        write(file, lines.join("\n"));
      }
    }
  }

  mutate?.(project.path);
  if (permitted) checkPublicImports(project.path, expectedImports);
  const { status, report, stderr } = runDaggerwing("-check", project.path);
  assert.equal(status, permitted ? 0 : 1, JSON.stringify(report.diagnostics) + stderr);
  assert.equal(report.status, permitted ? "success" : "failed");
  for (const result of report.results) assert.equal(result.coverage, "complete", result.constraint);
  const actual = report.findings.flatMap(({ constraint, relationship, target, evidence }: Finding) =>
    evidence.map(({ file, line, column }) => `${constraint} ${relationship} ${file}:${line}:${column} -> ${target.file}`));
  assert.deepEqual(actual.sort(), expectedFindings.sort());
}

test("all permitted consumers can import and re-export public values and types", () => checkImports(true));
test("private imports and re-exports fail at the exact site under the expected entry rule", () => checkImports(false));

test("rejects missing public import evidence even when the target still has other imports", () => {
  assert.throws(() => checkImports(true, directory => {
    const file = join(directory, "src/cli/reporting-entry-0.ts");
    const lines = readFileSync(file, "utf8").split("\n");
    assert.match(lines[3], /^export type /);
    writeFileSync(file, lines.slice(0, 3).join("\n"));
  }), /Public import evidence differs/);
});
