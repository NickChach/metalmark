import { join } from "node:path";
import { mapperConfig, output } from "../../../acceptance/content-mappers/mapping-project.ts";
import { panel, project } from "../../../acceptance/content-mappers/project.ts";
import { expect, test } from "vitest";
import { graphReport } from "../../../../src/analysis/graph/typescript-graph.ts";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

const config = { compilerOptions: { strict: true, module: "ESNext", types: [] } };

function analyse(lines: string[]) {
  using dir = createTempDirectory("candidates");
  const path = writeTypeScriptProject(dir.path, config, { "main.ts": lines.join("\n") });
  const result = resolveTypeScriptCalls(path, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  return result;
}

test("preserves the indexed variable and reports separate returned implementations through a forwarding factory", () => {
  using dir = createTempDirectory("return-alternatives");
  const path = writeTypeScriptProject(dir.path, config, { "main.ts": [
    "export function predicate(flag: boolean) {",
    "  if (flag) return (x: number) => x > 0;",
    "  return (x: number) => x < 0;",
    "}",
    "function prepare(flag: boolean) { return predicate(flag); }",
    "const evaluate = prepare(true);",
    "evaluate(42);",
  ].join("\n") });
  const detailed = graphReport(path, true);
  expect(detailed.diagnostics).toBeUndefined();
  expect(detailed.edges).toEqual(graphReport(path).edges);
  expect(detailed.edges.filter(e => e.kind === "CALLS").map(e => e.to).sort())
    .toEqual(["function:main.ts#predicate", "function:main.ts#prepare", "variable:main.ts#evaluate"]);
  expect(detailed.callImplementations).toEqual([{
    from: "file:main.ts", file: "main.ts", line: 7, column: 1, endLine: 7, endColumn: 13,
    resolution: "alternatives", exhaustive: true, basis: "return-values",
    candidates: [
      { id: "function:main.ts#predicate::<return>", file: "main.ts", line: 2, column: 20 },
      { id: "function:main.ts#predicate::<return>%232", file: "main.ts", line: 3, column: 10 },
    ],
  }]);
}, 15000);

test.each([
  ["private", "", "", true, undefined],
  ["exported", "export ", "", false, "exported-function"],
  ["barrel", "", "export { sequence as forward };", false, "exported-function"],
  ["escaped", "", "export const registry = { sequence };", false, "escaping-reference"],
  ["exported alias", "", "export const external = sequence;", false, "exported-function"],
] as const)("tracks %s callback suppliers without turning alternatives into calls", (_, prefix, escape, exhaustive, issue) => {
  const result = analyse([
    prefix + "function sequence(items: string[], match: (s: string) => boolean) { return items.some(item => match(item)); }",
    "export function first(a: string[]) { return sequence(a, item => item.startsWith('a')); }",
    "const alias = sequence;",
    "export function second(a: string[]) { return alias(a, item => item.endsWith('z')); }",
    escape,
  ]);
  const site = result.callImplementations?.find(s => s.line === 1);
  expect(site?.candidates.map(x => [x.id, x.line])).toEqual([
    ["function:main.ts#first::<supplier>", 2], ["function:main.ts#second::<supplier>", 4],
  ]);
  expect(site?.exhaustive).toBe(exhaustive);
  expect(site?.resolution).toBe(exhaustive ? "alternatives" : "partial");
  if (issue) expect(site?.limitations).toContain(issue);
  expect(result.calls.some(c => c.calleeId.includes("<supplier>"))).toBe(false);
  if (exhaustive) expect(result.unresolvedCalls?.find(s => s.line === 1 && s.evidence?.basis === "parameter")
    ?.evidence?.signatureCandidates?.map(c => c.line)).toEqual([2, 4]);
});

test("keeps context through aliases and nested functions, and bounds cyclic and unknown values", () => {
  const result = analyse([
    "export function use(flag: boolean, unknown: () => number) {",
    "  function a() { return 1 }",
    "  function b() { return 2 }",
    "  function forward<T>(v: T) { return v }",
    "  const x = flag ? a : b; const y = x; y();",
    "  const mixed = flag ? unknown : a; mixed();",
    "  let changed = a; changed = b; changed();",
    "  function loop(): typeof a { return flag ? a : loop(); }",
    "  loop()();",
    "  unknown();",
    "  const pair = flag ? forward(a) : forward(b); pair();",
    "  const same = flag ? forward(a) : forward(a); same();",
    "}",
  ]);
  expect(result.callImplementations?.map(s => [s.line, s.resolution, s.exhaustive, s.candidates.map(c => c.line)])).toEqual([
    [5, "alternatives", true, [2, 3]], [6, "partial", false, [2]], [7, "partial", false, [2]],
    [9, "partial", false, [2]], [10, "unknown", false, []],
    [11, "alternatives", true, [2, 3]],
  ]);
  expect(result.calls.some(s => s.line === 12 && s.calleeId === "function:main.ts#use::a")).toBe(true);
  expect(result.callImplementations?.find(s => s.line === 9)?.limitations).toContain("cyclic-flow");
});

test("imported callers contribute evidence without closing an exported API", () => {
  using dir = createTempDirectory("imported-callers");
  const path = writeTypeScriptProject(dir.path, { compilerOptions: { ...config.compilerOptions, moduleResolution: "bundler" } }, {
    "api.ts": "export function run(cb: () => number) { return cb(); }",
    "client.ts": "import { run } from './api'; export function use() { run(() => 1); }",
  });
  const result = graphReport(path, true);
  expect(result.diagnostics).toBeUndefined();
  expect(result.callImplementations).toMatchObject([{
    from: "function:api.ts#run", exhaustive: false, resolution: "partial", limitations: ["exported-function"],
    candidates: [{ id: "function:client.ts#use::<supplier>", file: "client.ts", line: 1 }],
  }]);
});

test("keeps overloads, default inputs, spreads and writes separate from supplier closure", () => {
  const result = analyse([
    "export function main(flag: boolean, rest: [() => number]) {",
    "  function first(): number;",
    "  function first() { return 1 }",
    "  function second() { return 2 }",
    "  function defaults(cb = () => 0) { return cb() }",
    "  defaults(); defaults(first);",
    "  function forwarded(cb: () => number) { return cb() }",
    "  forwarded(first); forwarded(...rest);",
    "  function replace(cb: () => number) { if (flag) cb = second; return cb() }",
    "  replace(first);",
    "  const x = flag ? () => 3 : () => 4; x();",
    "}",
  ]);
  expect(result.callImplementations?.map(s => [s.line, s.resolution, s.candidates.map(c => c.line)])).toEqual([
    [5, "alternatives", [3, 5]], [7, "partial", [3]], [9, "unknown", []], [11, "alternatives", [11, 11]],
  ]);
  expect(result.callImplementations?.[1].limitations).toEqual(["unknown-supplier"]);
  expect(result.callImplementations?.[2].limitations).toContain("mutable-binding");
});

test("deduplicates equivalent bodies and preserves distinct branches with a shared signature", () => {
  const result = analyse([
    "function a() { return 1; }",
    "function b() { return 2; }",
    "export function choose(f: boolean): () => number { return f ? a : b; }",
    "const alias = a; alias();",
    "choose(false)();",
  ]);
  expect(result.callImplementations?.map(s => [s.line, s.resolution, s.candidates.map(c => c.line)])).toEqual([
    [4, "resolved", [1]], [5, "alternatives", [1, 2]],
  ]);
});

test("projects implementation locations and downgrades a missing generated alternative", () => {
  const script = [
    "export function run(flag: boolean) {",
    "  function yes() { return 1 }",
    "  function no() { return 2 }",
    "  const both = flag ? yes : no;",
    "  const mixed = flag ? yes : hidden;",
    "  both(); mixed();",
    "}",
  ].join("\n");
  const document = "<script>\n" + script + "\n</script>";
  using fixture = project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: output(document, "function hidden() { return 0 }\n\n", { original: script }) }),
  });
  const request = { configFile: join(fixture.dir, "tsconfig.json"), runExternalCode: true };
  const sites = graphReport(request, true).callImplementations!;
  expect(sites.map(s => [s.from, s.file, s.line, s.column, s.exhaustive, s.candidates.map(c => [c.id, c.file, c.line])]))
    .toEqual([
      ["function:src/Card.panel#run", panel, 7, 3, true, [
        ["function:src/Card.panel#run::yes", panel, 3], ["function:src/Card.panel#run::no", panel, 4],
      ]],
      ["function:src/Card.panel#run", panel, 7, 11, false, [["function:src/Card.panel#run::yes", panel, 3]]],
    ]);
  expect(sites[1].resolution).toBe("partial");
  expect(sites[1].limitations).toContain("unmapped-implementation");
  expect(resolveTypeScriptCalls(request, { includeUnresolved: true }).callImplementations)
    .toEqual(sites.map(({ from, ...site }) => site));
}, 15000);

test("exhausting the trace budget retains only partial evidence", () => {
  const result = analyse([
    "export function use(flag: boolean) {",
    "  function a() { return 1 }",
    "  function b() { return 2 }",
    "  const x0 = b;",
    ...Array.from({ length: 70 }, (_, i) => "  const x" + (i + 1) + " = x" + i + ";"),
    "  const fn = flag ? a : x70; fn();",
    "}",
  ]);
  expect(result.callImplementations).toMatchObject([{
    resolution: "partial", exhaustive: false, limitations: ["analysis-limit"], candidates: [{ line: 2 }],
  }]);
});

test.each(["", "run(b);"])("a closure write invalidates a narrowed default argument with %s", extra => {
  const result = analyse([
    "export {}; function a(){return 1} function b(){return 2} function c(){return 3}",
    "function run(cb=a){return cb()}",
    "let value:(()=>number)|undefined=undefined; function set(){value=c}",
    "set(); run(value);" + extra,
  ]);
  expect(result.calls.some(c => c.line === 2)).toBe(false);
  expect(result.callImplementations).toMatchObject([{ resolution: "partial", exhaustive: false }]);
  expect(result.callImplementations![0].limitations).toContain("unknown-supplier");
});

test("reserves existing callback identities ahead of newly discovered suppliers", () => {
  const result = analyse([
    "function many(f:()=>number){return f()}",
    "function single(f:()=>number){return f()}",
    "function other(f:()=>number){return f()} const alias=other;",
    "export function example(){many(()=>1);many(()=>2);alias(()=>4);single(()=>3)}",
  ]);
  expect(result.calls.filter(c => c.line === 2).map(c => c.calleeId)).toEqual(["function:main.ts#example::<callback>"]);
  expect(result.callImplementations![0].candidates.map(c => c.id))
    .toEqual(["function:main.ts#example::<supplier>", "function:main.ts#example::<supplier>%232"]);
});

test("named default exports retain local observations without closing the supplier set", () => {
  const result = analyse([
    "export default function run(cb:()=>number){return cb()}",
    "function a(){return 1} function b(){return 2}",
    "run(a); run(b);",
  ]);
  expect(result.callImplementations).toMatchObject([{ resolution: "partial", exhaustive: false,
    candidates: [{ id: "function:main.ts#a" }, { id: "function:main.ts#b" }], limitations: ["exported-function"] }]);
});

test("factory methods share implementation discovery and reject replaced receivers", () => {
  const result = analyse([
    "function a(){return 1} function b(){return 2}",
    "const factory={choose(flag:boolean){return flag?a:b}};",
    "class C {choose(flag:boolean){return flag?a:b}}",
    "class Other { constructor(){return {choose:()=>()=>3}} choose(){return a} }",
    "export function example(flag:boolean){",
    "  factory.choose(flag)();",
    "  new C().choose(flag)();",
    "  new Other().choose()();",
    "}",
  ]);
  expect(result.callImplementations?.map(s => [s.line, s.exhaustive, s.candidates.map(c => c.id)])).toEqual([
    [6, true, ["function:main.ts#a", "function:main.ts#b"]],
    [7, true, ["function:main.ts#a", "function:main.ts#b"]],
    [8, false, []],
  ]);
});

test("distinguishes nested invocations of the same forwarding helper from recursion", () => {
  const result = analyse([
    "export function a() {}",
    "export function b() {}",
    "declare const flag: boolean;",
    "function pick(cb: () => void) { return cb; }",
    "pick(pick(flag ? a : b))();",
    "function loop(): () => void { return flag ? a : loop(); }",
    "loop()();",
  ]);
  expect(result.callImplementations).toMatchObject([
    { line: 5, resolution: "alternatives", exhaustive: true, candidates: [{ line: 1 }, { line: 2 }] },
    { line: 7, resolution: "partial", limitations: ["cyclic-flow"], candidates: [{ line: 1 }] },
  ]);
});

test("evaluates a default referencing an earlier parameter at each factory invocation", () => {
  const result = analyse([
    "export function a() {}",
    "export function b() {}",
    "function choose(first: () => void, second = first) { return second; }",
    "choose(a)();",
    "choose(b, undefined)();",
    "choose(a, b)();",
  ]);
  expect(result.callImplementations?.map(s => [s.line, s.resolution, s.candidates.map(c => c.line)]))
    .toEqual([[4, "resolved", [1]], [5, "resolved", [2]]]);
  expect(result.calls.some(c => c.line === 6 && c.calleeId === "function:main.ts#b")).toBe(true);
});
