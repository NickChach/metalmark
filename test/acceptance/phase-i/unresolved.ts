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
    { name: "gaps.implementations", run() {
      using project = fixture([
        "function pick(flag: boolean) { if (flag) return () => 1; return () => 2; }",
        "export function use(flag: boolean) { const f = pick(flag); return f(); }",
        "export function open(cb: () => number) { return cb(); }",
        "open(() => 3);",
      ].join("\n"));
      const graph = project.graph();
      const sites = graph.callImplementations!;
      assert.deepEqual(sites.map(s => [s.line, s.resolution, s.exhaustive, s.candidates.map(c => c.line)]),
        [[2, "alternatives", true, [1, 1]], [3, "partial", false, [4]]]);
      assert.deepEqual(sites[0].candidates.map(c => c.id),
        ["function:main.cts#pick::<return>", "function:main.cts#pick::<return>%232"]);
      assert.deepEqual(project.report("-calls", "-include-unresolved").callImplementations,
        sites.map(({ from, ...site }) => site));
      assert.ok(!graph.edges.some(e => e.kind === "CALLS" && sites.some(s => s.candidates.some(c => c.id === e.to))));
      assert.deepEqual(graph.edges, project.report("-graph").edges);
      assert.deepEqual(project.report("-impact", "-symbol", "function:main.cts#pick").dependents.map(
        (d: { id: string }) => d.id), ["function:main.cts#use"]);
      const edited = project.report("-experiment", "-symbol", "function:main.cts#open", "-delete-function",
        "-include-graph", "-include-unresolved").graph;
      assert.deepEqual(edited.callImplementations, [sites[0]]);
      assert.deepEqual(project.graph(), graph);
    } },
    { name: "gaps.symbols", run() {
      using project = fixture([
        "export function use(s: string, a: Iterable<string>, k: symbol, d: Record<symbol, () => void>) {",
        "  s[Symbol.iterator]();", "  a[Symbol.iterator]();", "  d[k]();", "}",
        "class C { [Symbol.iterator]() { return 1; } }", "new C()[Symbol.iterator]();",
      ].join("\n"));
      const graph = project.graph();
      assert.deepEqual(graph.unresolved?.flatMap(s => s.kind === "CALLS" ?
        [[s.line, s.destination, s.evidence?.wellKnownSymbol]] : []),
        [[2, "standard-library", "iterator"], [3, "dynamic", "iterator"], [4, "dynamic", undefined]]);
      assert.ok(graph.edges.some(e => e.kind === "CALLS" && e.to === "method:main.cts#C%23[Symbol.iterator]"));
    } },
    { name: "gaps.constructors", run() {
      using project = fixture([
        "export {}; new TextDecoder(); new globalThis.TextDecoder();",
        "const D = TextDecoder; export function build() { return new D(); }",
        "function custom(TextDecoder: typeof globalThis.TextDecoder) { new TextDecoder(); }",
      ].join("\n"));
      const graph = project.graph();
      assert.deepEqual(graph.unresolved?.flatMap(s => s.kind === "CALLS" ? [[s.line, s.destination, s.evidence?.global]] : []),
        [...[1, 1].map(n => [n, "standard-library", "TextDecoder"]), [3, "dynamic", undefined]]);
      const id = "variable:main.cts#D";
      const provider = { global: "TextDecoder", destination: "standard-library", basis: "global-binding" };
      assert.deepEqual(graph.edges.find(e => e.kind === "CALLS" && e.to === id)?.evidence[0].globalConstructor, provider);
      assert.deepEqual(project.report("-calls").calls.find((c: { calleeId: string }) => c.calleeId === id).globalConstructor, provider);
      assert.deepEqual(project.report("-impact", "-symbol", id, "-edge-kind", "CALLS").dependents.map(
        (d: { id: string }) => d.id), ["function:main.cts#build"]);
      assert.deepEqual(graph.edges, project.report("-graph").edges);
      assert.ok(!graph.edges.some(e => e.kind === "IMPORTS"));
    } },
    { name: "gaps.certainty", run() {
      using project = fixture([
        "function a(){return 1} function b(){return 2} function c(){return 3}",
        "function run(cb=a){return cb()}",
        "let value:(()=>number)|undefined=undefined; function set(){value=c} set();run(b);run(value);",
        "export default function open(cb:()=>number){return cb()}",
        "open(a); open(b);",
        "const factory={choose(flag:boolean){return flag?a:b}}; factory.choose(true)();",
        "class C {constructor(){return {[Symbol.iterator](){return 1}}} [Symbol.iterator](){return 2}}",
        "new C()[Symbol.iterator]();",
        "export function mutate(flag:boolean){const x=[1];const y=flag?x:[2];y[Symbol.iterator]=()=>[3].values();",
        "x[Symbol.iterator]();}",
        "({TextEncoder}={TextEncoder: class extends TextEncoder {}});",
        "new TextEncoder();new globalThis.TextEncoder();",
        "function many(f:()=>number){return f()} function single(f:()=>number){return f()}",
        "export function example(){many(()=>1);many(()=>2);single(()=>3)}",
      ].join("\n"));
      const graph = project.graph();
      assert.equal(graph.diagnostics, undefined);
      const sites = graph.callImplementations!;
      assert.deepEqual(sites.map(s => [s.line, s.resolution, s.exhaustive, s.candidates.map(c => c.line)]), [
        [2, "partial", false, [1, 1]], [4, "partial", false, [1, 1]],
        [6, "alternatives", true, [1, 1]], [13, "alternatives", true, [14, 14]],
      ]);
      assert.deepEqual(project.report("-calls", "-include-unresolved").callImplementations,
        sites.map(({ from, ...site }) => site));
      assert.ok(graph.edges.some(e => e.kind === "CALLS" && e.from === "function:main.cts#single"
        && e.to === "function:main.cts#example::<callback>"));
      assert.deepEqual(graph.unresolved?.flatMap(s => s.kind === "CALLS" && [8, 10, 12].includes(s.line)
        ? [[s.line, s.destination]] : []), [[8, "dynamic"], [10, "dynamic"], [12, "dynamic"], [12, "dynamic"]]);
    } },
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
      const { unresolved, callImplementations, ...graph } = project.graph();
      assert.ok(Array.isArray(callImplementations));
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
      const { unresolved, callImplementations, ...ordinary } = project.graph();
      assert.ok(Array.isArray(callImplementations));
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
      const { unresolved, callImplementations, ...ordinary } = project.graph();
      assert.ok(Array.isArray(callImplementations));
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
