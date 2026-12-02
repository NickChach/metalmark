// Run after npm run build with: node test/acceptance/phase-i.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempDisposableSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

interface Location { file: string; line: number; column: number }
interface Edge { kind: string; from: string; to: string; evidence: Location[]; parallelEdges?: Edge[] }
interface Dependent { id: string; targetId: string; distance: number; path: Edge[] }
interface SymbolNode extends Location { id: string; inferredType?: string }
interface Probe extends Location { kind: string; from: string; to: string; present: boolean }

using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-acceptance-"));
const config = join(fixture.path, "tsconfig.json");
const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
function report<T>(command: string, ...args: string[]): T {
  const output = join(fixture.path, "report.json");
  const fd = openSync(output, "w");
  try {
    execFileSync(process.execPath, [cli, command, "--project", config, ...args], { stdio: ["ignore", fd, "inherit"] });
  } finally {
    closeSync(fd);
  }
  return JSON.parse(readFileSync(output, "utf8"));
}

const files: Record<string, string> = {
  "base.json": JSON.stringify({ compilerOptions: { strict: true, types: [], module: "esnext", moduleResolution: "bundler", jsx: "preserve" } }),
  "model.ts": [
    "export function price() { return 1; }",
    "export const Card = () => null;",
    "export interface Shape { count: number }",
    "export class Base { static run() { return 1; } }",
    "export const box: Shape = { count: 1 };",
  ].join("\n"),
  "barrel.ts": 'export * from "./model";',
  "node_modules/vitest/package.json": '{"name":"vitest","types":"index.d.ts"}',
  "node_modules/vitest/index.d.ts": "interface Register { (name: string, cb: () => void): void; only: Register } export declare const it: Register, describe: Register;",
  "excluded.ts": "export const excluded = true;",
};
const price = "function:model.ts#price";
const shape = "interface:model.ts#Shape";
const count = "property:model.ts#Shape%23count";
const base = "class:model.ts#Base";
const card = "variable:model.ts#Card";
const probes: Probe[] = [];
const roots: string[] = [];
const transitive: { id: string; via: string }[] = [];

// Each marker identifies the independently expected evidence column in the fixture.
for (const form of ["named", "alias", "namespace", "barrel"] as const) {
  const file = form + ".tsx";
  roots.push(file);
  const module = form === "barrel" ? "barrel" : "model";
  const names = ["price", "Shape", "Base", "Card", "box"];
  const refs = names.map(name => form === "namespace" ? "api." + name : form === "alias" ? name + "Alias" : name);
  const [fn, type, cls, tag, obj] = refs;
  const bindings = names.map((name, i) => form === "alias" ? name + " as " + refs[i] : name);
  const imports = form === "namespace" ? "* as api" : "{ " + bindings.join(", ") + " }";
  const lines: string[] = [];
  function row(from: string, kind: string, to: string, marked: string, present = true) {
    const column = marked.indexOf("§") + 1;
    assert.ok(column > 0 && marked.indexOf("§", column) === -1);
    lines.push(marked.replace("§", ""));
    const probe = { from, kind, to, file, line: lines.length, column, present };
    probes.push(probe);
    return probe;
  }
  const id = (kind: string, name: string) => kind + ":" + file + "#" + name;
  const terminal = (ref: string) => ref.replace(/\w+$/, "§$&");
  row("file:" + file, "IMPORTS", "file:" + module + ".ts", 'import ' + imports + ' from §"./' + module + '";');
  lines.push('import * as runner from "vitest";', "declare const flag: boolean, maybe: (() => number) | undefined;");
  row(id("function", "invoke"), "CALLS", price, 'export function invoke() { return §' + fn + '(); }');
  lines.push("export function entry() { return invoke(); }");
  transitive.push({ id: id("function", "entry"), via: id("function", "invoke") });
  row(id("method", "Owner%23m"), "CALLS", price, 'class Owner { m() { return [1].map(() => §' + fn + '()); } }');
  row(id("property", "Field%23n"), "CALLS", price, 'class Field { n = §' + fn + '(); }');
  row(id("class", "Ctor"), "CALLS", price, 'class Ctor { constructor(n = §' + fn + '()) {} }');
  row(id("enum-member", "Code.Ok"), "CALLS", price, 'enum Code { Ok = §' + fn + '() }');
  row(id("variable", "factory"), "CALLS", base, 'const factory = () => §new ' + cls + '();');
  row(id("function", "staticCall"), "CALLS", "method:model.ts#Base.run", 'function staticCall() { return §' + cls + '["run"](); }');
  row(id("variable", "fallback"), "REFERENCES", price, 'const fallback = maybe ?? §' + fn + ';');
  row(id("variable", "conditional"), "REFERENCES", price, 'const conditional = flag && §' + fn + ';');
  row(id("function", "defaulted"), "REFERENCES", price, 'function defaulted([f = §' + fn + ']: [(() => number)?]) { return f(); }');
  const defaultBinding = row(id("variable", "a"), "REFERENCES", price,
    'const { a = §' + fn + ', b: unrelated } = {} as { a?: () => number; b: string };');
  probes.push({ ...defaultBinding, from: id("variable", "unrelated"), present: false });
  row(id("function", "read"), "READS", count, 'function read() { return ' + obj + '.§count; }');
  row(id("function", "update"), "WRITES", count, 'function update() { ' + obj + '[§"count"]++; }');
  row(id("function", "bind"), "READS", count, 'function bind({ §count: n }: ' + type + ') { return n; }');
  row(id("type-alias", "Alias"), "TYPE_DEPENDS_ON", shape, 'type Alias = Array<' + terminal(type) + '>;');
  row(id("property", "Holder%23value"), "TYPE_DEPENDS_ON", shape, 'interface Holder { value: ' + terminal(type) + ' }');
  row(id("variable", "inferred"), "TYPE_DEPENDS_ON", shape, 'const §inferred = ' + obj + ';');
  row(id("interface", "Extended"), "EXTENDS", shape, 'interface Extended extends ' + terminal(type) + ' {}');
  row(id("class", "Child"), "EXTENDS", base, 'class Child extends ' + terminal(cls) + ' {}');
  row(id("class", "Impl"), "IMPLEMENTS", shape, 'class Impl implements ' + terminal(type) + ' { count = 0; }');
  row(id("class", "Page"), "RENDERS", card, 'class Page { view() { return [0].map(() => <§' + tag + ' />); } }');
  row("file:" + file, "TESTS", price, 'runner.describe("suite", () => runner.it.only("case", () => §' + fn + '()));');
  row("file:" + file, "TESTS", base, 'runner.it("make", () => §new ' + cls + '());');
  row(id("function", "shadow"), "CALLS", price, 'function shadow(price: () => number) { return §price(); }', false);
  row(id("function", "shadowTag"), "RENDERS", card, 'function shadowTag(Card: () => null) { return <§Card />; }', false);
  lines.push("interface Other { count: number }");
  row(id("function", "ambiguous"), "READS", count, 'function ambiguous(x: ' + type + ' | Other) { return x.§count; }', false);
  row(id("variable", "callable"), "CALLS", card, 'const callable = () => §' + tag + '();');
  row(id("function", "stored"), "CALLS", price, 'function stored() { const later = () => §' + fn + '(); return later; }', false);
  row(id("function", "argument"), "REFERENCES", price, 'function argument() { return [1].map(§' + fn + '); }');
  row(id("class", "Registry"), "REFERENCES", price, 'class Registry { handler = §' + fn + '; }');
  row(id("method", "Choose%23pick"), "REFERENCES", price, 'class Choose { pick() { return §' + fn + '; } }');
  row(id("property", "Cache%23stored"), "READS", count, 'class Cache { stored = ' + obj + '.§count; }');
  row(id("method", "Counter%23set"), "WRITES", count, 'class Counter { set() { ' + obj + '.§count = 4; } }');
  row(id("function", "assignment"), "READS", count, 'function assignment() { let n; ({ §count: n } = ' + obj + '); return n; }');
  row(id("function", "writeOnly"), "READS", count, 'function writeOnly() { ' + obj + '.§count = 4; }', false);
  row(id("type-alias", "Query"), "TYPE_DEPENDS_ON", price, 'type Query = typeof ' + terminal(fn) + ';');
  row(id("method", "Service%23run"), "TYPE_DEPENDS_ON", shape, 'class Service { run(x: ' + terminal(type) + ') { return x; } }');
  row(id("variable", "View"), "RENDERS", card, 'const View = () => <§' + tag + ' />;');
  row(id("class", "DeclaredBase"), "EXTENDS", base, 'declare class DeclaredBase extends ' + terminal(cls) + ' {}');
  row(id("class", "Contract"), "IMPLEMENTS", shape, 'abstract class Contract implements ' + terminal(type) + ' { abstract count: number; }');
  row("file:" + file, "TESTS", card, 'runner.it("callable", () => §' + tag + '());');
  row("file:" + file, "TESTS", "method:model.ts#Base.run", 'runner.it("method", () => §' + cls + '.run());');
  row("file:" + file, "IMPORTS", "file:model.ts", 'const load = () => import(§"./model");');
  lines.push('type Wrapped = ({ count: number });');
  row(id("function", "wrapped"), "READS", id("property", "Wrapped%23count"), 'function wrapped(x: Wrapped) { return x.§count; }');
  files[file] = lines.join("\n");
}

files["tsconfig.json"] = JSON.stringify({ extends: "./base.json", files: roots });
writeFixtureFiles(fixture.path, files);
let passed = 0;
const failures: string[] = [];
function check(ok: boolean, description: string) {
  if (ok) passed++;
  else failures.push(description);
}
const clean = <T>(command: string, ...args: string[]) => {
  const data = report<T & { diagnostics?: unknown[] }>(command, ...args);
  assert.deepEqual(data.diagnostics ?? [], [], command + " fixture diagnostics");
  return data;
};
const inspection = clean<{ sourceFiles: string[]; rootFiles: string[]; configFiles: string[] }>("inspect");
check(isDeepStrictEqual(inspection.rootFiles, [...roots].sort()), "configured roots");
check(isDeepStrictEqual(inspection.sourceFiles, [...roots, "barrel.ts", "model.ts"].sort()), "local source files");
check(isDeepStrictEqual(inspection.configFiles, ["base.json", "tsconfig.json"]), "inherited configuration");
const symbols = clean<{ symbols: SymbolNode[]; parameterSignatures: unknown }>("symbols");
const graph = clean<{ nodes: SymbolNode[]; edges: Edge[]; parameterSignatures: unknown }>("graph");
const nodeIds = new Set(graph.nodes.map(n => n.id));
check(nodeIds.size === graph.nodes.length && symbols.symbols.every(s => nodeIds.has(s.id)), "unique graph nodes and symbol inclusion");
const { parameterSignatures } = symbols;
check(Array.isArray(parameterSignatures) && isDeepStrictEqual(parameterSignatures, graph.parameterSignatures),
  "consistent parameter signatures");
check(graph.edges.every(e => nodeIds.has(e.from) && nodeIds.has(e.to)), "all edge endpoints exist");

for (const file of roots) {
  const identity = (kind: string, name: string) => kind + ":" + file + "#" + name;
  const declarations = [
    ["function", "invoke", "invoke()"], ["variable", "fallback", "fallback ="],
    ["class", "Field", "Field {"], ["property", "Field%23n", "n ="],
    ["method", "Owner%23m", "m()"], ["type-alias", "Alias", "Alias ="],
    ["interface", "Holder", "Holder {"], ["enum", "Code", "Code {"],
    ["enum-member", "Code.Ok", "Ok ="], ["property", "Wrapped%23count", "count:", "type Wrapped"],
    ["variable", "unrelated", "unrelated"],
  ];
  const lines = files[file].split("\n");
  for (const [kind, name, token, context] of declarations) {
    const line = lines.findIndex(s => s.includes(token) && (!context || s.startsWith(context)));
    assert.ok(line >= 0);
    const symbol = symbols.symbols.find(s => s.id === identity(kind, name));
    check(symbol?.file === file && symbol.line === line + 1 && symbol.column === lines[line].indexOf(token) + 1,
      "symbol identity and location: " + identity(kind, name));
  }
  check(symbols.symbols.find(s => s.id === identity("property", "Field%23n"))?.inferredType === "number",
    "inferred field type in " + file);
  const shadowLine = lines.findIndex(line => line.startsWith("function shadow("));
  assert.ok(shadowLine >= 0);
  const expectedSignature = {
    kind: "FunctionDeclaration", name: "shadow", file, line: shadowLine + 1, column: 1,
    ownerIds: [identity("function", "shadow")],
    parameters: [{ name: "price", type: "() => number", optional: false, rest: false, hasDefault: false }],
  };
  check(Array.isArray(parameterSignatures) && parameterSignatures.some(signature => isDeepStrictEqual(signature, expectedSignature)),
    "shadow parameter signature in " + file);
}

const calls = clean<{ calls: { callerId: string; calleeId: string; file: string; line: number; column: number }[] }>("calls");
const callKey = (from: string, to: string, site: Location) => JSON.stringify([from, to, site.file, site.line, site.column]);
const expectedCalls = graph.edges.filter(e => e.kind === "CALLS").flatMap(e => e.evidence.map(s => callKey(e.from, e.to, s)));
check(isDeepStrictEqual(expectedCalls.sort(), calls.calls.map(c => callKey(c.callerId, c.calleeId, c)).sort()), "calls and graph agree on all sites");

const impacts = new Map<string, Dependent[]>();
function impact(target: string) {
  let found = impacts.get(target);
  if (!found) {
    const result = clean<{ targetIds: string[]; dependents: Dependent[] }>("impact", "--symbol", target);
    check(isDeepStrictEqual(result.targetIds, [target]), "impact reports requested target " + target);
    found = result.dependents;
    impacts.set(target, found);
  }
  return found;
}
for (const p of probes) {
  const edge = graph.edges.find(e => e.from === p.from && e.to === p.to && e.kind === p.kind);
  const dependent = nodeIds.has(p.to) ? impact(p.to).find(d => d.id === p.from) : undefined;
  const first = dependent?.path?.[0];
  const hop = first && [first, ...(first.parallelEdges ?? [])].find(e => e.kind === p.kind && e.to === p.to);
  const matches = (e?: Edge) => e?.evidence.some(s => s.file === p.file && s.line === p.line && s.column === p.column);
  const direct = dependent?.distance === 1 && dependent.targetId === p.to && dependent.path?.length === 1
    && first?.from === p.from && first.to === p.to;
  const correct = p.present ? direct && hop?.from === p.from && matches(edge) && matches(hop) : !edge && !hop;
  const reason = !p.present ? "unexpected relationship" : !nodeIds.has(p.to) ? "missing target node"
    : !edge ? "missing graph edge" : !matches(edge) ? "wrong graph evidence" : "missing direct impact or evidence";
  check(!!correct, p.kind + " " + p.from + " -> " + p.to + " at " + p.file + ":" + p.line + ":" + p.column
    + " (" + reason + ")");
}
for (const { id, via } of transitive) {
  const dep = impact(price).find(d => d.id === id);
  check(dep?.distance === 2 && dep.targetId === price && isDeepStrictEqual(dep.path?.map(({ from, kind, to }) => [from, kind, to]), [
    [id, "CALLS", via],
    [via, "CALLS", price],
  ]), "transitive impact on " + id);
}
writeFileSync(join(fixture.path, "model.ts"), "\n" + files["model.ts"]);
const shifted = clean<typeof symbols>("symbols");
check(shifted.symbols.length === symbols.symbols.length && symbols.symbols.every(s => shifted.symbols.some(n =>
  n.id === s.id && n.column === s.column && n.line === s.line + Number(s.file === "model.ts"))), "IDs survive line shifts");
writeFileSync(join(fixture.path, "model.ts"), files["model.ts"].replace("function price()", "function price(required: number)"));
const modified = report<{ diagnostics?: { code: string; file: string; line: number }[] }>("inspect");
for (const file of roots) {
  const call = probes.find(p => p.file === file && p.from === "function:" + file + "#invoke")!;
  check(!!modified.diagnostics?.some(d => d.file === file && d.line === call.line && d.code === "TS2554"), "signature change diagnostic in " + file);
}
for (const failure of failures) console.error("FAIL", failure);
console.log(passed + " passed, " + failures.length + " failed (" + probes.length + " relationship probes)");
if (failures.length) process.exitCode = 1;
