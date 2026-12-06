// Run after npm run build with: node test/acceptance/phase-i.ts
import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { runCli } from "../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";
import { buildPhaseIFixture } from "./phase-i-fixture.ts";

interface Location { file: string; line: number; column: number }
interface Edge { kind: string; from: string; to: string; evidence: Location[]; parallelEdges?: Edge[] }
interface Dependent { id: string; targetId: string; distance: number; path: Edge[] }
interface SymbolNode extends Location { id: string; inferredType?: string }
interface Diagnostic extends Location { code: string; severity: string; message: string }

using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-acceptance-"));
const config = join(fixture.path, "tsconfig.json");
const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
function report<T>(command: string, ...args: string[]): T {
  const { status, signal, stdout, stderr } = runCli(cli, process.cwd(), [command, "--project", config, ...args], 30_000);
  if (stderr) process.stderr.write(stderr);
  assert.equal(status, 0, `${command} exited with ${signal ?? status}\n${stdout}`);
  return JSON.parse(stdout);
}

const { files, roots, probes, transitive, price } = buildPhaseIFixture({ assertedKeys: true });
writeFixtureFiles(fixture.path, files);
const cases = new Map<string, { name: string; passed: number; failures: string[] }>();
function check(name: string, ok: boolean, description: string) {
  let result = cases.get(name);
  if (!result) {
    result = { name, passed: 0, failures: [] };
    cases.set(name, result);
  }
  if (ok) result.passed++;
  else result.failures.push(description);
}
const clean = <T>(command: string, ...args: string[]) => {
  const data = report<T & { diagnostics?: unknown[] }>(command, ...args);
  assert.deepEqual(data.diagnostics ?? [], [], command + " fixture diagnostics");
  return data;
};
const inspection = clean<{ sourceFiles: string[]; rootFiles: string[]; configFiles: string[] }>("inspect");
check("ingestion.configured-files", isDeepStrictEqual(inspection.rootFiles, [...roots].sort()), "configured roots");
check("ingestion.configured-files", isDeepStrictEqual(inspection.sourceFiles, [...roots, "barrel.ts", "model.ts"].sort()), "local source files");
check("ingestion.configured-files", isDeepStrictEqual(inspection.configFiles, ["base.json", "tsconfig.json"]), "inherited configuration");
const symbols = clean<{ symbols: SymbolNode[]; parameterSignatures: unknown }>("symbols");
const graph = clean<{ nodes: SymbolNode[]; edges: Edge[]; parameterSignatures: unknown }>("graph");
const nodeIds = new Set(graph.nodes.map(n => n.id));
check("reports.graph-integrity", nodeIds.size === graph.nodes.length && symbols.symbols.every(s => nodeIds.has(s.id)), "unique graph nodes and symbol inclusion");
const { parameterSignatures } = symbols;
check("reports.parameter-agreement", Array.isArray(parameterSignatures) && isDeepStrictEqual(parameterSignatures, graph.parameterSignatures),
  "consistent parameter signatures");
check("reports.graph-integrity", graph.edges.every(e => nodeIds.has(e.from) && nodeIds.has(e.to)), "all edge endpoints exist");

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
  if (file === "named.tsx") {
    declarations.push(["property", "WithParameter%23total", "total ="], ["method", "Signed%23-1", "[-1]"]);
    check("symbols.declarations." + file, !nodeIds.has(identity("property", "WithParameter%23plain")), "plain constructor parameter has no property node");
    check("symbols.declarations." + file, symbols.symbols.find(s => s.id === identity("property", "WithParameter%23total"))?.inferredType === "number",
      "inferred constructor parameter property type");
  }
  const lines = files[file].split("\n");
  for (const [kind, name, token, context] of declarations) {
    const line = lines.findIndex(s => s.includes(token) && (!context || s.startsWith(context)));
    assert.ok(line >= 0);
    const symbol = symbols.symbols.find(s => s.id === identity(kind, name));
    check("symbols.declarations." + file, symbol?.file === file && symbol.line === line + 1 && symbol.column === lines[line].indexOf(token) + 1,
      "symbol identity and location: " + identity(kind, name));
  }
  check("symbols.declarations." + file, symbols.symbols.find(s => s.id === identity("property", "Field%23n"))?.inferredType === "number",
    "inferred field type in " + file);
  const settings = symbols.symbols.find(s => s.id === identity("property", "settings.amount"));
  const settingsLine = lines.findIndex(line => line.startsWith("const settings ="));
  check("symbols.declarations." + file, settings?.file === file && settings.inferredType === "number" && settings.line === settingsLine + 1
    && settings.column === lines[settingsLine].indexOf("[") + 1, "computed property identity, type and location in " + file);
  const shadowLine = lines.findIndex(line => line.startsWith("function shadow("));
  assert.ok(shadowLine >= 0);
  const expectedSignature = {
    kind: "FunctionDeclaration", name: "shadow", file, line: shadowLine + 1, column: 1,
    ownerIds: [identity("function", "shadow")],
    parameters: [{ name: "price", type: "() => number", optional: false, rest: false, hasDefault: false }],
  };
  check("symbols.parameters." + file, Array.isArray(parameterSignatures) && parameterSignatures.some(signature => isDeepStrictEqual(signature, expectedSignature)),
    "shadow parameter signature in " + file);
}

const calls = clean<{ calls: { callerId: string; calleeId: string; file: string; line: number; column: number }[] }>("calls");
const callKey = (from: string, to: string, site: Location) => JSON.stringify([from, to, site.file, site.line, site.column]);
const expectedCalls = graph.edges.filter(e => e.kind === "CALLS").flatMap(e => e.evidence.map(s => callKey(e.from, e.to, s)));
check("reports.call-agreement", isDeepStrictEqual(expectedCalls.sort(), calls.calls.map(c => callKey(c.callerId, c.calleeId, c)).sort()), "calls and graph agree on all sites");
const actualCalls = new Set(calls.calls.map(c => callKey(c.callerId, c.calleeId, c)));
for (const probe of probes) {
  if (probe.kind !== "CALLS") continue;
  check("cli.calls." + probe.file, actualCalls.has(callKey(probe.from, probe.to, probe)) === probe.present,
    `source-derived call site ${probe.from} -> ${probe.to} at ${probe.line}:${probe.column}`);
}

const impacts = new Map<string, Dependent[]>();
function impact(target: string) {
  let found = impacts.get(target);
  if (!found) {
    const result = clean<{ targetIds: string[]; dependents: Dependent[] }>("impact", "--symbol", target);
    check("reports.targets", isDeepStrictEqual(result.targetIds, [target]), "impact reports requested target " + target);
    found = result.dependents;
    impacts.set(target, found);
  }
  return found;
}
for (const p of probes) {
  const relationshipCase = "relationships." + p.kind + "." + p.file;
  const description = p.kind + " " + p.from + " -> " + p.to + " at " + p.file + ":" + p.line + ":" + p.column;
  const missingEndpoints = [p.from, p.to].filter(id => !nodeIds.has(id));
  if (missingEndpoints.length) {
    check(relationshipCase, false, description + " (missing graph nodes: " + missingEndpoints.join(", ") + ")");
    continue;
  }
  const edge = graph.edges.find(e => e.from === p.from && e.to === p.to && e.kind === p.kind);
  const dependent = impact(p.to).find(d => d.id === p.from);
  const first = dependent?.path?.[0];
  const hop = first && [first, ...(first.parallelEdges ?? [])].find(e => e.kind === p.kind && e.to === p.to);
  const matches = (e?: Edge) => e?.evidence.some(s => s.file === p.file && s.line === p.line && s.column === p.column);
  const direct = dependent?.distance === 1 && dependent.targetId === p.to && dependent.path?.length === 1
    && first?.from === p.from && first.to === p.to;
  const correct = p.present ? direct && hop?.from === p.from && matches(edge) && matches(hop) : !edge && !hop;
  const reason = !p.present ? "unexpected relationship" : !edge ? "missing graph edge"
    : !matches(edge) ? "wrong graph evidence" : "missing direct impact or evidence";
  check(relationshipCase, !!correct, description + " (" + reason + ")");
}
for (const { id, via } of transitive) {
  const dep = impact(price).find(d => d.id === id);
  check("traversal.transitive-path", dep?.distance === 2 && dep.targetId === price && isDeepStrictEqual(dep.path?.map(({ from, kind, to }) => [from, kind, to]), [
    [id, "CALLS", via],
    [via, "CALLS", price],
  ]), "transitive impact on " + id);
}
const enumImpact = impact("enum-member:named.tsx#Stage.First");
check("traversal.enum-chain", enumImpact.some(({ id, distance }) => id === "function:named.tsx#stage" && distance === 3),
  "implicit enum values carry impact through to a consumer");
check("traversal.enum-chain", !enumImpact.some(({ id }) => id === "enum-member:named.tsx#Stage.AfterReset"),
  "an explicit enum value breaks the implicit dependency chain");
check("traversal.binding-isolation", !impact("function:named.tsx#pickKey").some(({ id }) => id === "function:named.tsx#getTwo"),
  "computed binding does not affect a sibling's consumer");
check("traversal.getter-reader", impact(price).some(({ id, distance }) => id === "function:named.tsx#readAccessor" && distance === 2),
  "getter calls carry impact through to a property reader");
const count = "property:model.ts#Shape%23count";
const writerQuery = ["--symbol", count, "--edge-kind", "WRITES", "--max-depth", "1", "--no-paths"];
const expectedWriters = roots.flatMap(file => [
  `class:${file}#Counter`, `function:${file}#update`, `function:${file}#writeOnly`, `method:${file}#Counter%23set`,
]).sort();
const writerIds = () => clean<{ dependents: Dependent[] }>("impact", ...writerQuery).dependents.map(({ id }) => id).sort();
check("relationships.literal-keys", isDeepStrictEqual(writerIds(), expectedWriters), "asserted keys preserve filtered property writers");
check("reports.repeatability", isDeepStrictEqual(clean<typeof graph>("graph"), graph), "unchanged input repeats the graph report exactly");

const plain = buildPhaseIFixture();
writeFixtureFiles(fixture.path, plain.files);
const plainGraph = clean<typeof graph>("graph");
const edgeIdentity = ({ from, kind, to }: Edge) => [from, kind, to];
check("relationships.literal-keys", isDeepStrictEqual(plainGraph.nodes.map(n => n.id), graph.nodes.map(n => n.id)), "literal assertions preserve node identity");
check("relationships.literal-keys", isDeepStrictEqual(plainGraph.edges.map(edgeIdentity), graph.edges.map(edgeIdentity)), "literal assertions preserve graph relationships");
check("relationships.literal-keys", isDeepStrictEqual(writerIds(), expectedWriters), "plain keys preserve filtered property writers");
writeFixtureFiles(fixture.path, files);

const named = join(fixture.path, "named.tsx");
writeFileSync(named, files["named.tsx"].replace("function invoke() { return price(); }", "function invoke() { return Card(); }"));
const changed = clean<typeof graph>("graph");
const invoke = "function:named.tsx#invoke";
check("traversal.retargeted-call", isDeepStrictEqual(graph.edges.filter(e => e.from === invoke && e.kind === "CALLS").map(e => e.to),
  [price]), "original caller targets price");
check("traversal.retargeted-call", isDeepStrictEqual(changed.edges.filter(e => e.from === invoke && e.kind === "CALLS").map(e => e.to),
  ["variable:model.ts#Card"]), "switching the callee removes the old edge and adds the new one");
const callers = (callee: string) => clean<{ dependents: Dependent[] }>(
  "impact", "--symbol", callee, "--edge-kind", "CALLS", "--max-depth", "1",
).dependents;
check("traversal.retargeted-call", !callers(price).some(({ id }) => id === invoke) && callers("variable:model.ts#Card").some(({ id }) => id === invoke),
  "filtered CLI impact follows the new callee after the edit");
writeFileSync(named, files["named.tsx"]);

const dependency = "node_modules/vitest/index.d.ts";
const dependencyPath = join(fixture.path, dependency);
const basePath = join(fixture.path, "base.json");
const compiler = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
const expectedDiagnostic: Diagnostic = {
  code: "TS2304", severity: "error", message: "Cannot find name 'MissingAuditType'.", file: dependency, line: 2, column: 27,
};
writeFileSync(dependencyPath, files[dependency] + "\nexport type AuditResult = MissingAuditType;");
for (const skipLibCheck of [false, true]) {
  const { compilerOptions } = JSON.parse(files["base.json"]);
  writeFileSync(basePath, JSON.stringify({ compilerOptions: { ...compilerOptions, skipLibCheck } }));
  const result = runCli(compiler, fixture.path, ["--noEmit", "--pretty", "false", "-p", config], 30_000);
  const expected = skipLibCheck ? [] : [expectedDiagnostic];
  const tscDiagnostic = `${dependency}(2,27): error TS2304: ${expectedDiagnostic.message}`;
  check("diagnostics.skip-lib-check." + skipLibCheck, skipLibCheck ? result.status === 0 && !result.stdout.trim() : result.status === 2 && result.stdout.trim() === tscDiagnostic,
    `compiler dependency diagnostics with skipLibCheck=${skipLibCheck}`);
  const inspected = report<{ diagnostics?: Diagnostic[]; sourceFiles: string[] }>("inspect");
  check("diagnostics.skip-lib-check." + skipLibCheck, !inspected.sourceFiles.includes(dependency), "checked declaration stays outside the local source inventory");
  for (const [command, diagnosticReport] of [
    ["inspect", inspected],
    ["impact", report<{ diagnostics?: Diagnostic[] }>("impact", ...writerQuery)],
  ] as const) {
    check("diagnostics.skip-lib-check." + skipLibCheck, isDeepStrictEqual(diagnosticReport.diagnostics ?? [], expected), `${command} dependency diagnostics with skipLibCheck=${skipLibCheck}`);
  }
}
writeFileSync(basePath, files["base.json"]);
writeFileSync(dependencyPath, files[dependency]);
const restored = report<{ diagnostics?: Diagnostic[] }>("inspect");
check("diagnostics.recovery", !restored.diagnostics?.length, "removed declaration error clears diagnostics");

writeFileSync(join(fixture.path, "model.ts"), "\n" + files["model.ts"]);
const shifted = clean<typeof symbols>("symbols");
check("symbols.line-shift", shifted.symbols.length === symbols.symbols.length && symbols.symbols.every(s => shifted.symbols.some(n =>
  n.id === s.id && n.column === s.column && n.line === s.line + Number(s.file === "model.ts"))), "IDs survive line shifts");
writeFileSync(join(fixture.path, "model.ts"), files["model.ts"].replace("function price()", "function price(required: number)"));
const modified = report<{ diagnostics?: { code: string; file: string; line: number }[] }>("inspect");
for (const file of roots) {
  const call = probes.find(p => p.file === file && p.from === "function:" + file + "#invoke")!;
  check("diagnostics.signature-change." + file, !!modified.diagnostics?.some(d => d.file === file && d.line === call.line && d.code === "TS2554"), "signature change diagnostic in " + file);
}
const results = [...cases.values()].map(({ name, passed, failures }) => ({
  name,
  status: failures.length ? "failed" : "passed",
  assertions: passed + failures.length,
  ...(failures.length && { error: failures.join("\n") }),
}));
const passed = [...cases.values()].reduce((sum, item) => sum + item.passed, 0);
const failures = [...cases.values()].flatMap(item => item.failures);
if (process.argv.includes("--json")) console.log(JSON.stringify(results));
else {
  for (const failure of failures) console.error("FAIL", failure);
  console.log(passed + " passed, " + failures.length + " failed (" + probes.length + " relationship probes)");
}
if (failures.length) process.exitCode = 1;
