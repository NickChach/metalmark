import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { GitDiffReport } from "../../../src/analysis/git/git-diff.ts";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import type { resolveTypeScriptCalls } from "../../../src/analysis/relationships/calls/typescript-calls.ts";
import type { listTypeScriptSymbols } from "../../../src/analysis/symbols/typescript-symbols.ts";
import type { testsForChanges, testsForSymbols } from "../../../src/analysis/test-prioritisation.ts";
import type { runSourceTransformation } from "../../../src/experiments/transformations/engine/run-transformation.ts";
import type { DependencyEdge } from "../../../src/graph/dependency-graph.ts";
import type { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { commitBaseline } from "../phase-iii/project.ts";
import {
  anonymousTypesProject, card, collectorProject, consumerProject, copiedOperandsProject, edited, helperProject,
  hiddenTargetProject, inferredProject, money, moved, scopedScripts, splitHandlerProject, suite, utility, vueFiles,
  heritageProject, printedTypesProject, supplementalCallsProject, vueScripts, wrappedProject,
} from "./dependency-project.ts";
import { id, optIn, panel, report, tsc } from "./project.ts";

const quote = "function:" + card + "#quote";
const calculate = "function:" + card + "#calculatePrice";
const total = "variable:" + card + "#total";
const props = "interface:" + card + "#Props";
const item = "property:" + card + "#Props%23item";
const checkout = "function:src/checkout.ts#checkout";
const purchase = "function:" + panel + "#checkout";
const preview = "src/Preview.vue";
const generated = /\.vue\.ts\b|\.panel\.(?:\d+\.)?tsx?\b|__VLS_|compilerSpan|#generatedOnly\b|#regenerated\b|#phantom\b/;

type Fixture = () => Disposable & { dir: string };
type Symbols = ReturnType<typeof listTypeScriptSymbols>;
type Calls = ReturnType<typeof resolveTypeScriptCalls>;

// Share detached CLI observations only. Every case can run on its own.
function observe<T extends { diagnostics?: readonly unknown[] }>(create: Fixture, ...args: string[]) {
  let result: T | undefined;
  return () => {
    if (!result) {
      using p = create();
      result = report<T>(p.dir, ...args, optIn);
    }
    assert.deepEqual(result.diagnostics ?? [], []);
    return result;
  };
}

const vue = observe<GraphReport>(vueScripts, "-graph");
const symbols = observe<Symbols>(vueScripts, "-symbols");
const calls = observe<Calls>(vueScripts, "-calls", "-include-unresolved");
const impact = observe<ReturnType<typeof findDependents> & { diagnostics?: unknown[] }>(
  vueScripts, "-impact", "-symbol", id, "-edge-kind", "CALLS",
);
const helpers = observe<GraphReport>(helperProject, "-graph");
const helperSymbols = observe<Symbols>(helperProject, "-symbols");
const helperCalls = observe<Calls>(helperProject, "-calls", "-include-unresolved");
const collectors = observe<GraphReport>(collectorProject, "-graph");
const consumers = observe<GraphReport>(consumerProject, "-graph");

function site(file: string, line: number, column: number) {
  return { file, line, column };
}

function call(from: string, to: string, file: string, line: number, column: number): DependencyEdge {
  return { from, kind: "CALLS", to, evidence: [site(file, line, column)] };
}

function locations(edges: readonly DependencyEdge[]) {
  return edges.flatMap(e => e.evidence.map(s => [e.from, e.kind, e.to, s.file, s.line, s.column])).sort();
}

function checkCalls(result: Calls["calls"], edges: readonly DependencyEdge[], expected: DependencyEdge[]) {
  const resolved = result.map(c => [c.callerId, "CALLS", c.calleeId, c.file, c.line, c.column]).sort();
  assert.deepEqual(locations(edges.filter(e => e.kind === "CALLS")), locations(expected));
  assert.deepEqual(resolved, locations(expected));
}

test("CM-CONFIG / compiler control accepts real Vue script imports in both directions", () => {
  using p = vueScripts();
  const control = runCli(tsc, p.dir, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(control.status, 0, control.stdout + control.stderr);
});

test("CM-CONFIG / compiler control accepts the mapped collector, helper and test projects", () => {
  for (const create of [collectorProject, helperProject, consumerProject]) {
    using p = create();
    const control = runCli(tsc, p.dir, ["--runExternalCode", "--pretty", "false"], 60_000);
    assert.equal(control.status, 0, control.stdout + control.stderr);
    assert.deepEqual(p.transforms().map(t => t.file).sort(), create === consumerProject ? [panel, suite] : [panel]);
  }
});

test("CM-IMPORTS / Vue and TypeScript resolve runtime and type-only imports to original modules", () => {
  const imports = vue().edges.filter(e => e.kind === "IMPORTS");
  assert.deepEqual(imports.flatMap(e => e.evidence.map(s => [
    e.from, e.to, s.file, s.line, s.column, s.import?.specifier, s.import?.kind, s.import?.resolution,
  ])).sort(), [
    ["file:" + card, "file:src/money.ts", card, 2, 33, "../money", "runtime", "typescript"],
    ["file:" + card, "file:src/model.ts", card, 3, 30, "../model", "type-only", "typescript"],
    ["file:" + preview, "file:src/money.ts", preview, 2, 33, "./money", "runtime", "typescript"],
    ["file:src/checkout.ts", "file:" + card, "src/checkout.ts", 1, 23, "./components/ProductCard.vue", "runtime", "typescript"],
  ].sort());
});

test("CM-SYMBOLS / normal script and setup-only declarations agree across symbols and graph", () => {
  for (const nodes of [symbols().symbols, vue().nodes]) {
    const actual = nodes.flatMap(n => "line" in n && (n.file === preview || n.id === quote)
      ? [[n.id, n.file, n.line, n.column, "inferredType" in n && n.inferredType]] : []);
    assert.deepEqual(actual.sort(), [
      [quote, card, 4, 17, "(item: Product) => string"],
      ["function:" + preview + "#preview", preview, 3, 10, "(format: (x: number) => string) => string"],
      ["variable:" + preview + "#label", preview, 6, 7, "string"],
    ].sort());
  }
});

test("CM-IDENTITY / a combined script keeps setup functions, variables, interfaces and members", () => {
  for (const nodes of [symbols().symbols, vue().nodes]) {
    const actual = nodes.flatMap(n => "line" in n && n.file === card ? [[n.id, n.line, n.column]] : []);
    assert.deepEqual(actual.sort(), [[quote, 4, 17], [props, 9, 11], [item, 9, 19], [calculate, 10, 10], [total, 13, 7]].sort());
  }
});

test("CM-SYMBOLS / both script signatures retain their authored owner and imported parameter type", () => {
  for (const result of [symbols(), vue()]) {
    const signatures = result.parameterSignatures!.filter(s => s.file === card);
    assert.deepEqual(signatures.map(s => [s.name, s.line, s.column, s.ownerIds, s.parameters.map(p => [p.name, p.type])]), [
      ["quote", 4, 1, [quote], [["item", "Product"]]],
      ["calculatePrice", 10, 1, [calculate], [["item", "Product"]]],
    ]);
  }
});

const quoteCall = call(quote, id, card, 5, 10);
const checkoutCall = call(checkout, quote, "src/checkout.ts", 2, 37);
const calculateCall = call(calculate, id, card, 11, 10);
const totalCall = call(total, calculate, card, 13, 15);

test("CM-CALLS / native caller and Vue export resolve across the file boundary and import alias", () => {
  const from = [checkout, quote];
  checkCalls(calls().calls.filter(c => from.includes(c.callerId)),
    vue().edges.filter(e => from.includes(e.from)), [checkoutCall, quoteCall]);
});

test("CM-CALLS / calls and graph attribute setup invocations to their original declarations", () => {
  checkCalls(calls().calls, vue().edges, [checkoutCall, quoteCall, calculateCall, totalCall]);
});

test("CM-CALLS / a shadowing parameter and a built-in remain unresolved at their Vue sites", () => {
  assert.deepEqual(calls().unresolvedCalls?.filter(c => c.file === preview), [
    { ...site(preview, 4, 10), endLine: 4, endColumn: 19, destination: "dynamic", evidence: {
      basis: "parameter", signature: { origin: "project-local", kind: "FunctionType", ...site(preview, 3, 26) },
    }, reason: "no-local-target" },
    { ...site(preview, 6, 15), endLine: 6, endColumn: 24, destination: "standard-library", evidence: { basis: "value-binding" }, reason: "no-local-target" },
  ]);
  assert.deepEqual(calls().calls.filter(c => c.file === preview), []);
  assert.deepEqual(vue().edges.filter(e => e.kind !== "IMPORTS" && e.evidence.some(s => s.file === preview)), []);
});

test("CM-CALLS / setup calls resolved to authored functions leave no unresolved or generated copies", () => {
  assert.deepEqual(calls().unresolvedCalls?.filter(c => c.file === card), []);
  assert.doesNotMatch(JSON.stringify([symbols(), calls(), vue()]), generated);
});

test("CM-TYPES / an exported Vue function depends on the imported interface and reads its property", () => {
  assert.deepEqual(locations(vue().edges.filter(e => e.from === quote && e.kind !== "CALLS")), [
    [quote, "READS", "property:src/model.ts#Product%23price", card, 5, 22],
    [quote, "TYPE_DEPENDS_ON", "interface:src/model.ts#Product", card, 4, 29],
  ]);
});

test("CM-TYPES / setup annotations retain the local interface, member and function owners", () => {
  const product = "interface:src/model.ts#Product";
  const edges = vue().edges.filter(e => e.to === product && e.from !== quote);
  assert.deepEqual(locations(edges), [
    [props, "TYPE_DEPENDS_ON", product, card, 9, 25],
    [item, "TYPE_DEPENDS_ON", product, card, 9, 25],
    [calculate, "TYPE_DEPENDS_ON", product, card, 10, 31],
  ].sort());
});

test("CM-VALUES / reading a typed property inside setup retains the original function owner", () => {
  const reads = vue().edges.filter(e => e.kind === "READS" && e.from !== quote);
  assert.deepEqual(locations(reads), [
    [calculate, "READS", "property:src/model.ts#Product%23price", card, 11, 22],
  ]);
});

test("CM-IMPACT / reverse calls reach a Vue export and its transitive TypeScript consumer", () => {
  const result = impact();
  assert.deepEqual(result.targetIds, [id]);
  const consumers = result.dependents.filter(d => d.id === quote || d.id === checkout);
  assert.deepEqual(consumers.map(d => [d.id, d.distance, d.targetId, d.path]).sort(), [
    [quote, 1, id, [quoteCall]], [checkout, 2, id, [checkoutCall, quoteCall]],
  ].sort());
  assert.doesNotMatch(JSON.stringify(result), generated);
});

test("CM-IMPACT / setup paths exclude file fallbacks, shadows and generated consumers", () => {
  const others = impact().dependents.filter(d => d.id !== quote && d.id !== checkout);
  assert.deepEqual(others.map(d => [d.id, d.distance, d.targetId, d.path]).sort(), [
    [calculate, 1, id, [calculateCall]], [total, 2, id, [totalCall, calculateCall]],
  ].sort());
});

const sale = "function:" + panel + "#sale";
const saleCall = call(sale, "function:src/tax.ts#tax", panel, 6, 42);

test("CM-IDENTITY / a supplemental-only function has one original identity, signature and call", () => {
  for (const nodes of [helperSymbols().symbols, helpers().nodes]) {
    assert.deepEqual(nodes.flatMap(n => "line" in n && n.name === "sale" ? [[n.id, n.file, n.line, n.column]] : []),
      [[sale, panel, 6, 17]]);
  }
  for (const result of [helperSymbols(), helpers()]) {
    const signatures = result.parameterSignatures!.filter(s => s.name === "sale");
    assert.deepEqual(signatures.map(s => [s.ownerIds, s.file, s.line, s.column]), [[[sale], panel, 6, 1]]);
  }
  checkCalls(helperCalls().calls.filter(c => c.callerId === sale), helpers().edges.filter(e => e.from === sale), [saleCall]);
  assert.doesNotMatch(JSON.stringify([helperCalls(), helperSymbols(), helpers()]), generated);
});

test("CM-GENERATED / an immutable generated alias forwards a call to its only application target", () => {
  const result = helperCalls();
  checkCalls(result.calls, helpers().edges, [call("function:" + panel + "#direct", id, panel, 2, 35), saleCall]);
  assert.ok(!result.unresolvedCalls?.some(c => c.file === panel && c.line === 2));
});

test("CM-GENERATED / a conditional helper cannot invent either target or a public dependency", () => {
  const graph = helpers();
  assert.ok(graph.nodes.some(n => n.id === "function:" + panel + "#uncertain"));
  assert.deepEqual(graph.edges.filter(e => e.kind !== "CALLS" || e.from !== "function:" + panel + "#direct"), [saleCall]);
  assert.deepEqual(helperCalls().calls.filter(c => c.file === panel && c.line === 3), []);
  assert.ok(!graph.nodes.some(n => /#(?:price|choose|flag|issue)$/.test(n.id) && "file" in n && n.file === panel));
});

test("CM-CALLS / authored calls to hidden targets remain unresolved once per original site", () => {
  const result = observe<Calls>(hiddenTargetProject, "-calls", "-include-unresolved")();
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.unresolvedCalls?.filter(c => c.file !== utility).sort((a, b) => a.file.localeCompare(b.file)), [
    { ...site(panel, 1, 23), endLine: 1, endColumn: 32, destination: "unknown", reason: "no-local-target" },
    { ...site("src/consumer.ts", 2, 1), endLine: 2, endColumn: 12, destination: "unknown", reason: "no-local-target" },
  ]);
});

test("CM-GENERATED / formatted types hide compiler-only names and retain safe inference", () => {
  for (const nodes of [helperSymbols().symbols, helpers().nodes]) {
    const receipt = nodes.find(n => n.id === "variable:" + panel + "#receipt");
    const amount = nodes.find(n => n.id === "variable:" + panel + "#amount");
    assert.ok(receipt && amount && "inferredType" in amount);
    assert.equal(amount.inferredType, "42");
    assert.doesNotMatch(JSON.stringify(nodes), /InternalReceipt/);
  }
});

test("CM-IDENTITY / generated wrappers preserve shadows and only immutable alias chains forward", () => {
  const graph = observe<GraphReport>(wrappedProject, "-graph")();
  const result = observe<Calls>(wrappedProject, "-calls", "-include-unresolved")();
  const owner = "function:" + panel + "#quote";
  const variable = "variable:" + panel + "#";
  assert.deepEqual(graph.nodes.flatMap(n => "line" in n && n.file === panel ? [[n.id, n.line]] : []).sort(), [
    [owner, 2], [variable + "total", 6], [variable + "callback", 7], [variable + "uncertain", 8],
  ].sort());
  checkCalls(result.calls, graph.edges, [call(owner, id, panel, 3, 17), call(variable + "total", owner, panel, 6, 15)]);
  assert.deepEqual(locations(graph.edges.filter(e => e.kind !== "CALLS")), [
    [variable + "callback", "REFERENCES", id, panel, 7, 18],
  ]);
});

test("CM-GENERATED / inferred helper types stay private across imports while authored spellings survive", () => {
  for (const result of [observe<GraphReport>(inferredProject, "-graph")(), observe<Symbols>(inferredProject, "-symbols")()]) {
    const nodes = "nodes" in result ? result.nodes : result.symbols;
    const types = nodes.flatMap(n => "line" in n && n.file !== utility
      ? [[n.name, "inferredType" in n ? n.inferredType : null]] : []);
    assert.deepEqual(types.sort(), [
      ["label", '"InternalReceipt"'], ["cb", "(issue: string) => string"], ["receipt", null], ["wrap", null],
      ["display", null], ["other", null], ["callback", null],
    ].sort());
    assert.equal(result.parameterSignatures!.find(s => s.name === "display")?.parameters[0].type, null);
  }
});

test("CM-VALUES / references and property accesses use distinct original read and write sites", () => {
  const update = "function:" + panel + "#update";
  const amount = "property:src/model.ts#state.amount";
  const state = "variable:src/model.ts#state";
  const edges = collectors().edges.filter(e => ["REFERENCES", "READS", "WRITES"].includes(e.kind));
  assert.deepEqual(locations(edges), [
    ["variable:" + panel + "#callback", "REFERENCES", id, panel, 8, 25],
    [update, "WRITES", amount, panel, 10, 9],
    [update, "READS", amount, panel, 10, 24],
    [update, "READS", state, panel, 10, 3],
    [update, "READS", state, panel, 10, 18],
  ].sort());
});

test("CM-TYPES / mapped heritage preserves extends and implements as separate relationships", () => {
  const offer = "class:" + panel + "#Offer";
  assert.deepEqual(locations(collectors().edges.filter(e => e.from === offer)), [
    [offer, "EXTENDS", "class:src/model.ts#Base", panel, 7, 28],
    [offer, "IMPLEMENTS", "interface:src/model.ts#Contract", panel, 7, 44],
  ]);
});

test("CM-RENDERS / mapped JSX reports the authored component and excludes generated JSX", () => {
  assert.deepEqual(locations(collectors().edges.filter(e => e.kind === "RENDERS")), [
    ["function:" + panel + "#render", "RENDERS", "function:src/model.ts#Badge", panel, 12, 36],
  ]);
  assert.ok(!collectors().edges.some(e => e.to.endsWith("#Ghost")));
});

test("CM-REGRESSION / Electron IPC preserves channel, handler and callback ownership", () => {
  const graph = collectors();
  const handler = "ipc-handler:" + panel + "#invoke:quote";
  const channel = "ipc-channel:invoke:quote";
  const handlers = graph.nodes.filter(n => n.kind === "ipc-handler");
  assert.deepEqual(handlers, [{ id: handler, kind: "ipc-handler", name: "quote", ...site(panel, 14, 16) }]);
  assert.deepEqual(graph.nodes.filter(n => n.kind === "ipc-channel").map(n => n.id), [channel]);
  const ipc = graph.edges.filter(e => e.kind === "IPC");
  assert.deepEqual(ipc.flatMap(e => e.evidence.map(s => [
    e.from, e.to, s.file, s.line, s.column, s.ipc?.channel, s.ipc?.role,
  ])).sort(), [
    ["function:" + panel + "#request", channel, panel, 13, 55, "quote", "invoke"],
    [channel, handler, panel, 14, 16, "quote", "handle"],
    ["file:" + panel, handler, panel, 14, 16, "quote", "handle"],
  ].sort());
  const resolved = observe<Calls>(collectorProject, "-calls")();
  checkCalls(resolved.calls, graph.edges, [
    call(handler, id, panel, 14, 31),
    call("function:" + panel + "#repeat", "function:src/loop.ts#retry", panel, 15, 56),
    call("function:src/loop.ts#retry", "function:" + panel + "#repeat", "src/loop.ts", 2, 51),
  ]);
});

test("CM-REGRESSION / supplemental IPC handlers use distinct original registrations in source order", () => {
  const graph = observe<GraphReport>(splitHandlerProject, "-graph")();
  const resolved = observe<Calls>(splitHandlerProject, "-calls")();
  const handler = "ipc-handler:" + panel + "#send:sync";
  assert.deepEqual(graph.nodes.filter(node => node.kind === "ipc-handler"), [
    { id: handler, kind: "ipc-handler", name: "sync", ...site(panel, 1, 12) },
    { id: handler + "#2", kind: "ipc-handler", name: "sync", ...site(panel, 2, 12) },
  ]);
  assert.deepEqual(locations(graph.edges.filter(edge => edge.from === "ipc-channel:send:sync")), [
    ["ipc-channel:send:sync", "IPC", handler, panel, 1, 12],
    ["ipc-channel:send:sync", "IPC", handler + "#2", panel, 2, 12],
  ].sort());
  checkCalls(resolved.calls, graph.edges, [
    call(handler, id, panel, 1, 26),
    call(handler + "#2", "function:src/tax.ts#tax", panel, 2, 26),
  ]);
});

test("CM-CYCLES / import and invocation cycles cross mapped files without a synthetic self-cycle", () => {
  using p = collectorProject();
  const result = report<{ cycles: unknown[]; diagnostics?: unknown[] }>(p.dir, "-cycles", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.cycles, [
    { members: ["file:" + panel, "file:src/loop.ts"], kinds: ["IMPORTS"] },
    { members: ["function:" + panel + "#repeat", "function:src/loop.ts#retry"], kinds: ["CALLS"] },
  ]);
});

const testsCheckout: DependencyEdge = {
  from: "file:" + suite, kind: "TESTS", to: purchase, evidence: [site(suite, 4, 24)],
};
const priceCall = call(purchase, id, panel, 5, 10);
const movedCall = call(purchase, id, panel, 7, 10);

test("CM-TESTS / only the original registration establishes a mapped test target", () => {
  const graph = consumers();
  assert.deepEqual(graph.edges.filter(e => e.kind === "TESTS" && e.from === "file:" + suite), [testsCheckout]);
  assert.deepEqual(graph.edges.filter(e => e.to === id), [priceCall]);
  assert.deepEqual(graph.edges.filter(e => e.from === "file:" + suite && e.kind === "IMPORTS" && e.to === "file:" + panel), [{
    from: "file:" + suite, kind: "IMPORTS", to: "file:" + panel,
    evidence: [{ ...site(suite, 3, 26), import: { specifier: "./Card.panel", kind: "runtime", resolution: "typescript" } }],
  }]);
});

test("CM-TESTS / symbol selection follows the mapped test through checkout to the native utility", () => {
  using p = consumerProject();
  const result = report<ReturnType<typeof testsForSymbols>>(p.dir, "-tests", "-symbol", id, optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.targetIds, [id]);
  assert.deepEqual(result.tests, [{
    file: suite, distance: 2, reasons: [{ targetId: id, distance: 2, path: [testsCheckout, priceCall] }],
  }]);
  assert.doesNotMatch(JSON.stringify(result), generated);
});

test("CM-IDENTITY / every public graph edge has unique endpoints and original evidence", () => {
  for (const graph of [vue(), collectors(), consumers(), helpers()]) {
    const ids = new Set(graph.nodes.map(n => n.id));
    assert.equal(ids.size, graph.nodes.length);
    assert.doesNotMatch(JSON.stringify(graph), generated);
    const files = new Set(graph.sourceFiles);
    const keys = new Set<string>();
    for (const edge of graph.edges) {
      const key = JSON.stringify([edge.from, edge.kind, edge.to]);
      assert.ok(ids.has(edge.from) && ids.has(edge.to), key);
      assert.ok(!keys.has(key), key);
      keys.add(key);
      assert.ok(edge.evidence.length > 0, key);
      assert.equal(new Set(edge.evidence.map(s => JSON.stringify(s))).size, edge.evidence.length, key);
      for (const s of edge.evidence) {
        assert.ok(files.has(s.file) && s.line > 0 && s.column > 0, JSON.stringify(s));
      }
    }
    for (const signature of graph.parameterSignatures!) {
      for (const owner of signature.ownerIds ?? []) assert.ok(ids.has(owner), owner);
    }
  }
});

test("CM-EXPERIMENTS / deleting a native utility matches physical Vue diagnostics and original call owners", () => {
  using baseline = vueScripts();
  using modified = vueScripts();
  writeFileSync(join(modified.dir, utility), "export {}\n");
  const control = runCli(tsc, modified.dir, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(control.status, 2, control.stdout + control.stderr);
  const errors = [...control.stdout.matchAll(/^(.+?)\((\d+),(\d+)\): error (TS\d+):/gm)]
    .map(([, file, line, column, code]) => [file, Number(line), Number(column), code]).sort();
  assert.deepEqual(errors, [[preview, 2, 10, "TS2305"], [card, 2, 10, "TS2305"]].sort());

  const result = report<ReturnType<typeof runSourceTransformation>>(
    baseline.dir, "-experiment", "-symbol", id, "-delete-function", optIn,
  );
  for (const [file, contents] of Object.entries(vueFiles)) assert.equal(readFileSync(join(baseline.dir, file), "utf8"), contents);
  assert.deepEqual(result.introducedDiagnostics.map(d => [d.file, d.line, d.column, d.code]).sort(), errors);
  assert.deepEqual(result.resolvedDiagnostics, []);
  assert.doesNotMatch(JSON.stringify(result), generated);
  assert.deepEqual(result.graphDelta, {
    addedNodeIds: [], removedNodeIds: [id], addedEdges: [],
    removedEdges: [calculate, quote].map(from => ({ from, kind: "CALLS", to: id })),
  });
});

function changeNative(dir: string) {
  commitBaseline(dir);
  writeFileSync(join(dir, utility), money.replace("String(value)", "String(value + 1)"));
  // The mapped source shifts and the mapper regenerates its helpers and drops a supplemental copy.
  writeFileSync(join(dir, panel), moved);
}

test("CM-GIT / a native edit keeps the mapped caller at its own position in each snapshot", () => {
  using p = consumerProject();
  changeNative(p.dir);
  const diff = report<GitDiffReport>(p.dir, "-diff", optIn);
  assert.deepEqual(diff.diagnostics, { baseline: [], head: [] });
  assert.deepEqual(diff.changes.map(c => [c.id, c.status]), [[id, "modified"]]);
  assert.deepEqual(diff.files.map(f => f.path), [utility]);
  const consumed = diff.changes[0].dependents.find(d => d.id === purchase);
  assert.deepEqual(consumed?.baseline, { distance: 1, path: [priceCall] });
  assert.deepEqual(consumed?.head, { distance: 1, path: [movedCall] });
  assert.doesNotMatch(JSON.stringify(diff), generated);
});

test("CM-GIT / an edited mapped declaration reports its original name and source lines", () => {
  using p = consumerProject();
  commitBaseline(p.dir);
  writeFileSync(join(p.dir, panel), edited);
  const diff = report<GitDiffReport>(p.dir, "-diff", optIn);
  assert.deepEqual(diff.diagnostics, { baseline: [], head: [] });
  assert.deepEqual(diff.changes.map(c => [c.id, c.status, c.file, c.baselineLine, c.line, c.column]),
    [[purchase, "modified", panel, 4, 4, 17]]);
  assert.deepEqual(diff.files.map(f => f.path), [panel]);
  assert.deepEqual(diff.files[0].diff.filter(line => line.kind !== "context"), [
    { kind: "deletion", line: 5, text: "  return price(42)" },
    { kind: "addition", line: 5, text: "  return price(43)" },
  ]);
  assert.doesNotMatch(JSON.stringify(diff), generated);
});

test("CM-TESTS / Git selection explains the native edit using the mapped head path", () => {
  using p = consumerProject();
  changeNative(p.dir);
  const result = report<ReturnType<typeof testsForChanges>>(p.dir, "-tests", optIn);
  assert.deepEqual(result.diagnostics, { baseline: [], head: [] });
  assert.deepEqual(result.targetIds, [id]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.tests, [{
    file: suite, distance: 2, reasons: [{ targetId: id, distance: 2, snapshot: "head", path: [testsCheckout, movedCall] }],
  }]);
  assert.doesNotMatch(JSON.stringify(result), generated);
});

const scoped = observe<GraphReport>(scopedScripts, "-graph");
const copied = observe<GraphReport>(copiedOperandsProject, "-graph");

test("CM-IDENTITY / script and setup shadows keep distinct callers and overloads", () => {
  const graph = scoped();
  const result = observe<Symbols>(scopedScripts, "-symbols")();
  const measure = "function:src/Both.vue#measure";
  const amount = "variable:src/Both.vue#amount";
  const second = "function:src/money.ts#second";
  for (const nodes of [graph.nodes, result.symbols]) {
    assert.deepEqual(nodes.flatMap(n => "line" in n && n.file === "src/Both.vue" ? [[n.id, n.line]] : []).sort(), [
      [measure, 4], [measure + "#2", 8], [amount, 5], [amount + "#2", 9],
    ].sort());
  }
  assert.deepEqual(result.parameterSignatures.filter(s => s.name === "measure").map(s => s.ownerIds),
    [[measure], [measure], [measure + "#2"]]);
  const resolved = observe<Calls>(scopedScripts, "-calls")();
  checkCalls(resolved.calls, graph.edges, [
    call(measure, "function:src/money.ts#first", "src/Both.vue", 4, 36),
    call(measure + "#2", second, "src/Both.vue", 8, 29),
    call(amount, measure, "src/Both.vue", 5, 23),
    call(amount + "#2", measure + "#2", "src/Both.vue", 9, 16),
    call("variable:src/main.ts#total", measure, "src/main.ts", 2, 22),
  ]);
  using p = scopedScripts();
  const impact = report<ReturnType<typeof findDependents>>(p.dir, "-impact", "-symbol", second, "-edge-kind", "CALLS", optIn);
  assert.deepEqual(impact.dependents.map(d => d.id), [measure + "#2", amount + "#2"]);
});

test("CM-VALUES / combined scripts retain setup statement reads writes and references", () => {
  const file = "src/Both.vue";
  const owner = "file:" + file;
  const count = "property:src/money.ts#state.count";
  assert.deepEqual(locations(scoped().edges.filter(e => e.from === owner && e.kind !== "IMPORTS")), [
    [owner, "READS", count, file, 10, 7],
    [owner, "WRITES", count, file, 10, 7],
    [owner, "READS", "variable:src/money.ts#state", file, 10, 1],
    [owner, "REFERENCES", "function:src/money.ts#first", file, 11, 2],
    [owner, "REFERENCES", "function:src/money.ts#use", file, 11, 17],
  ].sort());
  using p = scopedScripts();
  const impact = report<ReturnType<typeof findDependents>>(p.dir, "-impact", "-symbol", count, optIn);
  assert.deepEqual(impact.dependents.map(d => [d.id, d.distance, d.path?.map(e => e.to)]), [
    [owner, 1, [count]], ["file:src/main.ts", 2, [owner, count]],
  ]);
});

test("CM-TESTS / a generated test around an authored call cannot recommend a file", () => {
  assert.deepEqual(copied().edges.filter(e => e.kind === "CALLS"), [call("variable:" + panel + "#total", id, panel, 3, 22)]);
  assert.deepEqual(copied().edges.filter(e => e.kind === "TESTS"), []);
  using p = copiedOperandsProject();
  assert.deepEqual(report<ReturnType<typeof testsForSymbols>>(p.dir, "-tests", "-symbol", id, optIn).tests, []);
});

test("CM-VALUES / a generated assignment cannot turn an authored read into a write", () => {
  const count = "property:src/model.ts#state.count";
  assert.deepEqual(locations(copied().edges.filter(e => e.to === count)), [
    ["variable:" + panel + "#selected", "READS", count, panel, 4, 31],
  ]);
});

test("CM-RENDERS / a generated JSX tag cannot turn an authored reference into a render", () => {
  assert.deepEqual(locations(copied().edges.filter(e => e.to === "function:src/model.ts#Badge")), [
    ["variable:" + panel + "#component", "REFERENCES", "function:src/model.ts#Badge", panel, 5, 26],
  ]);
});

test("CM-GENERATED / anonymous members and parameters preserve only authored names", () => {
  for (const result of [observe<GraphReport>(anonymousTypesProject, "-graph")(), observe<Symbols>(anonymousTypesProject, "-symbols")()]) {
    const nodes = "nodes" in result ? result.nodes : result.symbols;
    const types = nodes.flatMap(n => "line" in n && (n.kind === "variable" || n.kind === "function") && n.file !== utility
      ? [[n.name, "inferredType" in n ? n.inferredType : null]] : []);
    assert.deepEqual(types.sort(), [
      ["select", null], ["data", null], ["pass", null], ["render", null], ["cb", null], ["value", null],
      ["local", "(__internal: string) => string"], ["authored", "{ __internal: number; }"],
    ].sort());
    for (const name of ["pass", "render"]) {
      assert.equal(result.parameterSignatures!.find(s => s.name === name)?.parameters[0].type, null);
    }
  }
});

test("CM-GENERATED / supplemental rebinding cannot redirect an authored call", () => {
  const graph = observe<GraphReport>(supplementalCallsProject, "-graph")();
  const result = observe<Calls>(supplementalCallsProject, "-calls")();
  checkCalls(result.calls, graph.edges, [
    call("variable:" + panel + "#total", id, panel, 2, 22),
    call("variable:" + panel + "#subtotal", id, panel, 3, 25),
  ]);
  const impact = observe<ReturnType<typeof findDependents> & { diagnostics?: unknown[] }>(
    supplementalCallsProject, "-impact", "-symbol", "function:src/tax.ts#tax",
  )();
  assert.deepEqual(impact.dependents, []);
});

test("CM-GENERATED / only authored heritage clauses establish inheritance", () => {
  const graph = observe<GraphReport>(heritageProject, "-graph")();
  const file = "src/Derived.panel";
  const owner = "class:" + file + "#C";
  assert.deepEqual(locations(graph.edges.filter(e => e.kind === "EXTENDS" || e.kind === "IMPLEMENTS")), [
    [owner, "EXTENDS", "class:src/base.ts#Base", file, 2, 24],
    [owner, "IMPLEMENTS", "interface:src/base.ts#Shape", file, 2, 40],
  ]);
});

test("CM-GENERATED / printed accessors and tuple labels preserve only authored names", () => {
  for (const result of [observe<GraphReport>(printedTypesProject, "-graph")(), observe<Symbols>(printedTypesProject, "-symbols")()]) {
    const nodes = "nodes" in result ? result.nodes : result.symbols;
    assert.deepEqual(nodes.flatMap(n => n.kind === "variable" && n.file === panel
      ? [[n.name, "inferredType" in n ? n.inferredType : null]] : []).sort(), [
      ["getter", null], ["setter", null], ["tuple", null],
      ["originalGetter", "{ readonly key: number; }"], ["originalSetter", "{ key: number; }"],
      ["originalTuple", "[label: string]"],
    ].sort());
  }
});
