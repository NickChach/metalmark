import assert from "node:assert/strict";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

export function unresolvedCases(cli: string) {
  function fixture(source: string, file = "main.cts", extra: Record<string, string> = {}) {
    const dir = createTempDirectory("unresolved");
    writeTypeScriptProject(dir.path, { compilerOptions: { types: [], module: "nodenext", allowJs: true } }, {
      ...extra, [file]: source, "other.cts": "export const value = 1;",
      "node_modules/good/package.json": '{"name":"good","types":"index.d.ts"}',
      "node_modules/good/index.d.ts": "export declare const value: number;",
    });
    function report(...args: string[]) {
      const result = runCli(cli, dir.path, args, 30_000);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      return JSON.parse(result.stdout);
    }
    return { report, graph: (): GraphReport => report("-graph", "-include-unresolved"), [Symbol.dispose]: () => dir[Symbol.dispose]() };
  }
  const contract = (column: number) => ({ origin: "project-local", file: "main.cts", kind: "FunctionType", line: 1, column });
  return [
    { name: "gaps.computed", run() {
      using project = fixture([
        "export function load(s:string, cb:()=>void) {",
        "  import(s);", "  import('./' + s);", "  import(`./${s}`);", "  require(s);", "  cb();", "}",
      ].join("\n"));
      const graph = project.graph();
      const owner = { file: "main.cts", column: 3, from: "function:main.cts#load" };
      assert.deepEqual(graph.unresolved, [
        ...[2, 3, 4, 5].map(line => ({ ...owner, line, kind: "IMPORTS", reason: "computed-specifier",
          importKind: line === 5 ? "require" : "dynamic" })),
        { ...owner, line: 6, endLine: 6, endColumn: 7, kind: "CALLS", reason: "no-local-target",
          destination: "dynamic", evidence: { basis: "parameter", signature: contract(35) } },
      ]);
      assert.ok(!graph.edges.some(edge => edge.kind === "IMPORTS" || edge.kind === "CALLS"));
      assert.deepEqual(project.graph(), graph);
    } },
    { name: "gaps.literal", run() {
      using project = fixture([
        'import { x } from "absent";', 'import "./missing";', 'import "good";', 'import "node:fs";',
        'import("./other.cjs");', 'import(("./other.cjs"));', 'import("./other.cjs" as const);', 'require("./other.cjs");',
      ].join("\n"));
      const { unresolved, ...graph } = project.graph();
      assert.deepEqual(unresolved, [
        { kind: "IMPORTS", reason: "unresolved-module", specifier: "absent", file: "main.cts", line: 1, column: 19, importKind: "runtime" },
        { kind: "IMPORTS", reason: "relative-path", specifier: "./missing", file: "main.cts", line: 2, column: 8, importKind: "side-effect" },
      ]);
      assert.deepEqual(graph, project.report("-graph"));
      assert.ok(graph.diagnostics?.some(item => item.code === "TS2307"));
      assert.ok(!graph.nodes.some(node => node.id === "package:absent"));
      const sites = graph.edges.flatMap(edge => edge.evidence).filter(site => site.import).sort((a, b) => a.line - b.line);
      assert.deepEqual(sites.map(site => [site.line, site.import?.kind, site.import?.resolution]), [
        [2, "side-effect", "relative-path"], [3, "side-effect", "typescript"], [4, "side-effect", "node-builtin"],
        [5, "dynamic", "typescript"], [6, "dynamic", "typescript"], [7, "dynamic", "typescript"], [8, "require", "typescript"],
      ]);
    } },
    { name: "gaps.inline", run() {
      using project = fixture([
        'export type Missing = import("missing-types").T;',
        'export type Other = typeof import("./missing-util");',
        'export type Local = typeof import("./other.cjs").value;',
        'export type External = typeof import("good").value;',
      ].join("\n"));
      const { unresolved, ...ordinary } = project.graph();
      assert.deepEqual(ordinary, project.report("-graph"));
      const common = { kind: "IMPORTS", file: "main.cts", importKind: "type-only" };
      assert.deepEqual(unresolved, [
        { ...common, line: 1, column: 30, from: "type-alias:main.cts#Missing",
          specifier: "missing-types", reason: "unresolved-module" },
        { ...common, line: 2, column: 35, from: "type-alias:main.cts#Other",
          specifier: "./missing-util", reason: "relative-path" },
      ]);
      assert.deepEqual(ordinary.diagnostics?.filter(item => item.code === "TS2307").map(item => item.line), [1, 2]);
      assert.ok(!ordinary.nodes.some(node => node.id.includes("missing")));
    } },
    { name: "gaps.ambient", run() {
      using project = fixture([
        'import type { A } from "ambient";',
        'export type T = import("ambient").A;',
        'export type U = A;',
        'export type { A } from "ambient";',
        'import type { B } from "absent";',
        'export type V = import("absent").B;',
      ].join("\n"), "main.cts", { "types.d.ts": 'declare module "ambient" { export interface A {} }' });
      const { unresolved, ...ordinary } = project.graph();
      assert.deepEqual(ordinary, project.report("-graph"));
      assert.deepEqual(ordinary.diagnostics?.map(d => [d.code, d.line]), [["TS2307", 5], ["TS2307", 6]]);
      assert.deepEqual(unresolved?.map(site => site.kind === "IMPORTS" &&
        [site.line, site.importKind, site.specifier, site.reason]), [
        [5, "type-only", "absent", "unresolved-module"],
        [6, "type-only", "absent", "unresolved-module"],
      ]);
    } },
    { name: "gaps.chained", run() {
      using project = fixture("export function run(f: () => () => void) {\n  f()();\n  f()(\n  );\n}");
      const graph = project.graph();
      const site = { file: "main.cts", column: 3, from: "function:main.cts#run", kind: "CALLS", destination: "dynamic", reason: "no-local-target" };
      assert.deepEqual(graph.unresolved, [
        { ...site, evidence: { basis: "parameter", signature: contract(24) }, line: 2, endLine: 2, endColumn: 6 },
        { ...site, evidence: { basis: "runtime-value", signature: contract(30) }, line: 2, endLine: 2, endColumn: 8 },
        { ...site, evidence: { basis: "parameter", signature: contract(24) }, line: 3, endLine: 3, endColumn: 6 },
        { ...site, evidence: { basis: "runtime-value", signature: contract(30) }, line: 3, endLine: 4, endColumn: 4 },
      ]);
      assert.deepEqual(project.graph(), graph);
    } },
    { name: "gaps.help", run() {
      using dir = createTempDirectory("graph-help");
      for (const command of ["-graph", "-experiment"]) {
        const result = runCli(cli, dir.path, [command, "-help"], 30_000);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /-include-unresolved/);
        assert.match(result.stdout, /computed-specifier/);
        assert.match(result.stdout, /relative-path/);
        assert.match(result.stdout, /unsupported-scope/);
        assert.match(result.stdout, /no-local-target/);
        assert.match(result.stdout, /empty.*coverage/i);
        assert.match(result.stdout, command === "-graph" ? /installed dependencies/ : /graphDelta/);
      }
    } },
    { name: "gaps.scope", run() {
      using dir = createTempDirectory("unresolved-scope");
      writeTypeScriptProject(dir.path, { compilerOptions: { types: [], module: "esnext" } }, {
        "a.ts": "function local() {}\nconst nested = { service: { run() { return local(); } } };",
        "guide.mdx": "Hello\n\n{import(path)}\n\n{unknown()}\n\n```js\nimport(ignored)\n```",
      });
      const result = runCli(cli, dir.path, ["-graph", "-include-unresolved"], 30_000);
      assert.equal(result.status, 0, result.stderr);
      const graph: GraphReport = JSON.parse(result.stdout);
      assert.deepEqual(graph.unresolved?.map(({ file, line, column, kind, reason }) => [file, line, column, kind, reason]), [
        ["a.ts", 2, 44, "CALLS", "unsupported-scope"],
        ["guide.mdx", 3, 2, "IMPORTS", "computed-specifier"],
        ["guide.mdx", 5, 2, "CALLS", "no-local-target"],
      ]);
      const invocation = graph.unresolved?.at(-1);
      assert.ok(invocation?.kind === "CALLS");
      assert.deepEqual([invocation.endLine, invocation.endColumn], [5, 11]);
      assert.ok(!graph.edges.some(edge => edge.kind === "CALLS" || edge.kind === "IMPORTS"));
    } },
    { name: "gaps.shadow", run() {
      using project = fixture("function local() {}\nfunction use(require) { local(); require('fake'); }\nrequire(name);", "main.cjs");
      const graph = project.graph();
      assert.deepEqual(graph.unresolved?.map(site => [site.kind, site.line]), [["CALLS", 2], ["IMPORTS", 3]]);
      assert.ok(!graph.edges.some(edge => edge.kind === "IMPORTS"));
      const calls = project.report("-calls", "-include-unresolved");
      assert.equal(calls.calls.length, 1);
      assert.equal(calls.calls[0].calleeId, "function:main.cjs#local");
      assert.equal(calls.unresolvedCalls.length, 2);
      assert.equal(project.report("-impact", "-symbol", calls.calls[0].calleeId).dependents[0].id, "function:main.cjs#use");
    } },
  ];
}
