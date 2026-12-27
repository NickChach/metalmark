import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SpanMapFeature, SpanMapFidelity } from "typescript/ast";
import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";
import { collectTypeScriptGraph, type GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import type { resolveTypeScriptCalls } from "../../../src/analysis/relationships/calls/typescript-calls.ts";
import { projectRelationships } from "../../../src/analysis/source-mapping/relationship-projection.ts";
import type { listTypeScriptSymbols } from "../../../src/analysis/symbols/typescript-symbols.ts";
import { sourceLocation } from "../../../src/analysis/syntax/typescript-ast.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "../../../src/project/typescript-project.ts";
import {
  conflictingAliasProject, document, documents, empty, fidelity, generated, mapperConfig, mappingProject, output, partialProject, repeat, shifted,
} from "./mapping-project.ts";
import { checkMapper, id, invoke, optIn, panel, project, report, vueProject, type Inspection } from "./project.ts";

const quote = "function:src/Card.panel#__VLS_quote";
const native = "src/native.ts";
const files = [...Object.keys(documents), native, "src/money.ts", "src/tax.ts"].sort();
const originalCalls = [
  { file: repeat, line: 1, column: 4 },
  { file: repeat, line: 1, column: 13 },
  { file: repeat, line: 2, column: 1 },
];

function location({ file, line, column }: { file: string; line: number; column: number }) {
  return [file, line, column];
}

// Keep the CLI observations independent of the compiler control. Share only parsed
// reports between assertions so a focused run needs no other case to execute first.
function observation<T extends { diagnostics?: readonly unknown[] }>(...args: string[]) {
  let result: T | undefined;
  return () => {
    if (!result) {
      using p = mappingProject();
      result = report<T>(p.dir, ...args, optIn);
    }
    assert.deepEqual(result.diagnostics ?? [], []);
    return result;
  };
}

const graph = observation<GraphReport>("-graph");
const symbols = observation<ReturnType<typeof listTypeScriptSymbols>>("-symbols");
const calls = observation<ReturnType<typeof resolveTypeScriptCalls>>("-calls", "-include-unresolved");

test("CM-MAPPING / compiler control verifies projections, capabilities and supplemental ownership", () => {
  using p = mappingProject();
  using api = new API({ runExternalCode: true });
  const config = join(p.dir, "tsconfig.json");
  using snapshot = api.createSnapshot({ openProjects: [config], ensurePrograms: true });
  const program = snapshot.getConfiguredProject(config)!.program;
  assert.deepEqual([...program.getProgramDiagnostics(), ...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()], []);
  const source = (file: string) => program.getSourceFile(join(p.dir, file))!;
  for (const [file, original] of Object.entries(documents)) {
    assert.equal(source(file).originalText, original);
    assert.equal(source(file).contentMapper, "panel-mapper@1.2.3");
    assert.notEqual(source(file).text, original);
  }
  assert.equal(source(native).contentMapper, undefined);
  const copies = source(repeat).spanMap!.originalToVirtualSpans({ pos: 3, end: 11 }, SpanMapFeature.References);
  assert.deepEqual(copies.map(c => c.fidelity), [SpanMapFidelity.Exact, SpanMapFidelity.Exact]);
  const supplemental = source(repeat).supplementalSourceFileNames;
  assert.equal(supplemental?.length, 1);
  const extra = program.getSourceFile(supplemental[0])!;
  assert.equal(extra.canonicalSourceFileName, source(repeat).fileName);
  assert.equal(extra.originalText, documents[repeat]);
  assert.match(extra.text, /price\(3\)/);

  const { text, spanMap } = source(fidelity);
  assert.ok(spanMap);
  function reference(name: string) {
    const declaration = "const " + name + " = ";
    const pos = text.indexOf(declaration) + declaration.length;
    assert.equal(text.slice(pos, pos + 5), "price");
    return spanMap!.virtualToOriginalSpanForFeature({ pos, end: pos + 5 }, SpanMapFeature.References).fidelity;
  }
  assert.equal(reference("selected"), SpanMapFidelity.Atom);
  assert.equal(reference("split"), SpanMapFidelity.Approximate);
  assert.equal(reference("hidden"), SpanMapFidelity.None);
  assert.equal(reference("visible"), SpanMapFidelity.Exact);
  const card = source(panel);
  const pos = card.text.indexOf("__VLS_quote");
  const name = { pos, end: pos + "__VLS_quote".length };
  assert.equal(card.spanMap!.virtualToOriginalSpan(name).fidelity, SpanMapFidelity.Exact);
  assert.equal(card.spanMap!.virtualToOriginalSpanForFeature(name, SpanMapFeature.Rename).fidelity, SpanMapFidelity.None);
  const masked = text.indexOf("masked");
  assert.equal(spanMap.virtualToOriginalSpanForFeature({ pos: masked, end: masked + 6 },
    SpanMapFeature.DocumentSymbols).fidelity, SpanMapFidelity.None);
  assert.equal(source(panel).spanMap!.virtualToOriginalSpan({ pos: 0, end: 6 }).fidelity, SpanMapFidelity.None);
});

test("CM-IDENTITY / inspection lists only canonical inputs", () => {
  using p = mappingProject();
  const result = report<Inspection>(p.dir, "-inspect", optIn);
  checkMapper(result, "panel-mapper", "active", Object.keys(documents), [], "1.2.3");
  assert.deepEqual(result.rootFiles, files);
  assert.deepEqual(result.sourceFiles, files);
});

test("CM-MAPPING / only inferred type dependencies can use a declaration without a syntax span", () => {
  using p = project({
    [panel]: [
      "export interface Data { value: number }",
      "export function create(): Data { return { value: 1 } }",
      "export const data = create()",
    ].join("\n"),
  });
  withTypeScriptProject({ configFile: join(p.dir, "tsconfig.json"), runExternalCode: true }, context => {
    const from = `variable:${panel}#data`;
    const to = `interface:${panel}#Data`;
    const evidence = { file: panel, line: 3, column: 14 };
    function projectType(origin: "syntax" | "inferred") {
      return projectRelationships(context, {
        relationships: [{ from, to, kind: "TYPE_DEPENDS_ON", origin, evidence }],
        moduleNodes: [],
        relocateHandler: () => assert.fail("Unexpected IPC handler"),
      })?.relationships;
    }
    assert.deepEqual(projectType("syntax"), []);
    assert.deepEqual(projectType("inferred"), [{ from, to, kind: "TYPE_DEPENDS_ON", evidence }]);
  });
});

test("CM-MAPPING / nested snapshots keep compiler offsets and independent original locations", () => {
  using p = mappingProject();
  const input = { configFile: join(p.dir, "tsconfig.json"), runExternalCode: true };
  const path = join(p.dir, panel);
  function observe(context: TypeScriptProjectContext) {
    const source = context.project.program.getSourceFile(path)!;
    const declaration = source.statements.find(node => node.getText(source).includes("function __VLS_quote"))!;
    const result = collectTypeScriptGraph(context, { includeDeclarationTexts: true });
    assert.deepEqual(sourceLocation(source, declaration), { line: 7, column: 1 });
    assert.ok(result.declarationTexts.get(quote)?.length);
    const sites = result.edges.filter(e => e.from === quote && e.to === id && e.kind === "CALLS").flatMap(e => e.evidence.map(location));
    return { original: source.originalText, sites, syntax: result.declarationTexts.get(quote) };
  }
  withTypeScriptProject(input, baseline => {
    const before = observe(baseline);
    const changed = withTypeScriptProject(input, observe, { fileSystem: createFileSystemLayer([[path, shifted]]) });
    const after = observe(baseline);
    assert.equal(before.original, document);
    assert.equal(changed.original, shifted);
    assert.deepEqual(changed.syntax, before.syntax);
    assert.deepEqual(after, before);
    assert.deepEqual([before.sites, changed.sites], [[[panel, 6, 17]], [[panel, 9, 17]]]);
  });
  assert.equal(readFileSync(path, "utf8"), document);
});

test("CM-GENERATED / authored helper-like names survive synthetic declarations and wrappers", () => {
  const expected = [[quote, panel, 5, 17]];
  assert.deepEqual(symbols().symbols.filter(s => s.file === panel).map(s => [s.id, ...location(s)]), expected);
  assert.deepEqual(graph().nodes.flatMap(n => "line" in n && n.file === panel ? [[n.id, ...location(n)]] : []), expected);
});

test("CM-MAPPING / parameter signatures start at the original declaration", () => {
  for (const result of [symbols(), graph()]) {
    const signatures = result.parameterSignatures!.filter(s => s.file === panel);
    assert.deepEqual(signatures.map(s => [s.name, s.ownerIds, ...location(s)]), [["__VLS_quote", [quote], panel, 5, 1]]);
  }
});

test("CM-GENERATED / only original imports contribute package and file dependencies", () => {
  const { nodes, edges } = graph();
  assert.deepEqual(nodes.filter(n => n.kind === "package").map(n => n.id), ["package:authored"]);
  const imports = edges.filter(e => e.kind === "IMPORTS" && e.from !== "file:" + native);
  assert.deepEqual(imports.flatMap(e => e.evidence.map(site => [e.from, e.to, site.import?.specifier, ...location(site)])), [
    ["file:" + panel, "file:src/money.ts", "./money", panel, 3, 31],
    ["file:" + panel, "package:authored", "authored", panel, 4, 8],
  ]);
});

test("CM-MAPPING / multiline mixed endings and astral text use one-based UTF-16 call sites", () => {
  const resolved = calls().calls.filter(c => c.file === panel);
  assert.deepEqual(resolved, [{ callerId: quote, calleeId: id, file: panel, line: 6, column: 17 }]);
  const edges = graph().edges.filter(e => e.kind === "CALLS" && e.evidence.some(site => site.file === panel));
  assert.deepEqual(edges.map(e => [e.from, e.to, e.evidence.map(location)]), [[quote, id, [[panel, 6, 17]]]]);
});

test("CM-GENERATED / unresolved sites exclude generated calls", () => {
  assert.deepEqual(calls().unresolvedCalls?.filter(c => c.file === panel), [
    { file: panel, line: 6, column: 28, endLine: 6, endColumn: 37, destination: "standard-library",
      evidence: { basis: "value-binding" }, reason: "no-local-target" },
  ]);
});

test("CM-GENERATED / supplemental inputs never have independent public identities", () => {
  assert.deepEqual(graph().sourceFiles, files);
  for (const result of [graph(), symbols(), calls()]) {
    assert.doesNotMatch(JSON.stringify(result), /\.panel\.(?:\d+\.)?ts\b|#extra\b/);
  }
});

test("CM-MAPPING / calls collapse copies but keep distinct and supplemental-only sites", () => {
  const sites = calls().calls.filter(c => c.file.startsWith(repeat)).sort((a, b) => a.line - b.line || a.column - b.column);
  assert.deepEqual(sites, originalCalls.map(site => ({ callerId: "file:" + repeat, calleeId: id, ...site })));
});

test("CM-MAPPING / graph merges canonical and supplemental evidence exactly once", () => {
  const edges = graph().edges.filter(e => e.kind === "CALLS" && e.evidence.some(site => site.file.startsWith(repeat)));
  assert.deepEqual(edges, [{ from: "file:" + repeat, kind: "CALLS", to: id, evidence: originalCalls }]);
});

function references(owner: string) {
  return graph().edges.filter(e => e.kind === "REFERENCES" && e.from === "variable:" + fidelity + "#" + owner);
}

test("CM-MAPPING / a verified whole-token alias retains its original start", () => {
  assert.deepEqual(references("selected").map(e => [e.to, e.evidence.map(location)]), [[id, [[fidelity, 1, 25]]]]);
});

test("CM-MAPPING / competing whole-token targets do not establish ownership", () => {
  assert.ok(graph().nodes.some(n => n.id === "variable:" + fidelity + "#ambiguous"));
  assert.deepEqual(references("ambiguous"), []);
});

test("CM-MAPPING / a split identifier cannot supply precise dependency evidence", () => {
  assert.ok(graph().nodes.some(n => n.id === "variable:" + fidelity + "#split"));
  assert.deepEqual(references("split"), []);
});

test("CM-MAPPING / adjacent segments respect reference and declaration capabilities separately", () => {
  const names = symbols().symbols.filter(s => s.file === fidelity).map(s => s.name);
  assert.ok(names.includes("hidden") && names.includes("visible"));
  assert.ok(!names.includes("masked"));
  assert.ok(!graph().nodes.some(n => n.id === "variable:" + fidelity + "#masked"));
  assert.deepEqual(references("masked"), []);
  assert.deepEqual(references("hidden"), []);
  assert.deepEqual(references("visible").map(e => [e.to, e.evidence.map(location)]), [[id, [[fidelity, 4, 25]]]]);
});

test("CM-GENERATED / a mapped reference inside a type-checking call is not an invocation", () => {
  const tax = "function:src/tax.ts#tax";
  assert.deepEqual(calls().calls.filter(c => c.file === fidelity), []);
  assert.deepEqual(graph().edges.filter(e => e.kind === "CALLS" && e.to === tax), []);
  assert.deepEqual(references("retained").map(e => [e.to, e.evidence.map(location)]), [[tax, [[fidelity, 7, 25]]]]);
});

test("CM-GENERATED / empty and wholly synthetic outputs cannot invent application evidence", () => {
  for (const file of [empty, generated]) {
    assert.ok(graph().sourceFiles.includes(file));
    assert.deepEqual(symbols().symbols.filter(s => s.file === file), []);
    assert.deepEqual(calls().calls.filter(c => c.file === file), []);
    assert.deepEqual(graph().edges.filter(e => e.evidence.some(site => site.file === file)), []);
    assert.deepEqual(graph().nodes.filter(n => "file" in n && n.file === file && n.kind !== "file"), []);
  }
});

test("CM-REGRESSION / native declarations, signatures, imports and calls keep their positions", () => {
  assert.deepEqual(symbols().symbols.filter(s => s.id === id).map(location), [["src/money.ts", 1, 17]]);
  assert.deepEqual(symbols().parameterSignatures.filter(s => s.name === "price").map(location), [["src/money.ts", 1, 1]]);
  assert.deepEqual(calls().calls.filter(c => c.file === native), [
    { file: native, line: 2, column: 22, callerId: "variable:src/native.ts#total", calleeId: id },
  ]);
  assert.deepEqual(graph().edges.flatMap(e => e.evidence.filter(s => s.file === native).map(location)),
    [[native, 1, 23], [native, 2, 22]]);
});

test("CM-MAPPING / invalid bounds report the failed original and preserve native results", () => {
  const invalid = { text: "export const ghost = 1", extension: ".ts", mappings: [[0, 6, 0, 6, 0]] };
  using p = project({ [panel]: "bad", "tsconfig.json": mapperConfig({ bad: invalid }) });
  const result = report<GraphReport>(p.dir, "-graph", optIn);
  assert.deepEqual(result.diagnostics?.map(d => [d.file, d.code, d.line, d.column]), [[panel, "TS18069", 1, 1]]);
  assert.deepEqual(result.nodes.filter(n => n.kind !== "file").map(n => n.id), [id]);
  assert.deepEqual(result.edges, []);
});

test("CM-MAPPING / rename-disabled text cannot be edited", () => {
  using p = mappingProject();
  const result = invoke(p.dir, "-experiment", "-symbol", quote, "-rename", "renamed", optIn);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /mapped source|rename.*(?:disabled|unsupported)/i);
  assert.equal(readFileSync(join(p.dir, panel), "utf8"), document);
});

test("CM-GENERATED / real Vue script evidence excludes compiler helpers and implicit imports", () => {
  using p = vueProject();
  const result = report<GraphReport>(p.path, "-graph", optIn);
  const file = "src/ProductCard.vue";
  const currency = result.nodes.filter(n => n.id === "variable:" + file + "#currency");
  assert.deepEqual(currency.flatMap(n => "line" in n ? [location(n)] : []), [[file, 2, 14]]);
  assert.ok(!result.nodes.some(n => n.id.includes("#__VLS_") || n.id === "variable:" + file + "#defineProps"));
  const imports = result.edges.filter(e => e.kind === "IMPORTS" && e.from === "file:" + file);
  assert.deepEqual(imports.flatMap(e => e.evidence.map(site => [e.to, ...location(site)])), [
    ["file:src/PriceLabel.vue", file, 6, 24],
    ["file:src/model.ts", file, 5, 30],
    ["file:src/money.ts", file, 7, 38],
  ]);
});

test("CM-GENERATED / a copied string and a generated initializer cannot publish a package or helper type", () => {
  using p = partialProject();
  const result = report<GraphReport>(p.dir, "-graph", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.ok(result.nodes.some(node => node.id === "variable:" + panel + "#selected"));
  assert.deepEqual(result.nodes.filter(node => node.kind === "package"), []);
  assert.doesNotMatch(JSON.stringify(result), /InternalResult|compilerSpan/);
});

test("CM-MAPPING / original headers and contiguous call segments survive a generated function body", () => {
  using p = partialProject();
  const result = report<GraphReport>(p.dir, "-graph", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  const total = "function:" + panel + "#total";
  const signatures = result.parameterSignatures!.filter(s => s.file === panel);
  assert.deepEqual(signatures.map(s => [s.name, s.ownerIds, ...location(s)]), [["total", [total], panel, 2, 1]]);
  const calls = result.edges.filter(e => e.from === total && e.kind === "CALLS");
  assert.deepEqual(calls, [{ from: total, to: id, kind: "CALLS", evidence: [{ file: panel, line: 2, column: 43 }] }]);
});

test("CM-MAPPING / a resolved original call supersedes its unresolved supplemental copy", () => {
  using p = partialProject();
  const result = report<ReturnType<typeof resolveTypeScriptCalls>>(p.dir, "-calls", "-include-unresolved", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(result.calls.filter(c => c.file === panel && c.line === 4), [
    { callerId: "file:" + panel, calleeId: id, file: panel, line: 4, column: 1 },
  ]);
  assert.deepEqual(result.unresolvedCalls?.filter(c => c.file === panel), []);
});

test("CM-MAPPING / a file-scope copy cannot duplicate a call owned by an original function", () => {
  using p = partialProject();
  const calls = report<ReturnType<typeof resolveTypeScriptCalls>>(p.dir, "-calls", optIn);
  const graph = report<GraphReport>(p.dir, "-graph", optIn);
  const owners = graph.edges.flatMap(e => e.kind === "CALLS" && e.to === id
    ? e.evidence.filter(site => site.file === panel && site.line === 2).map(() => e.from) : []);
  assert.deepEqual(owners, ["function:" + panel + "#total"]);
  assert.deepEqual(calls.calls.filter(c => c.file === panel && c.line === 2).map(c => c.callerId), owners);
});

test("CM-MAPPING / an exact reference rules out a conflicting supplemental alias", () => {
  using p = conflictingAliasProject();
  const result = report<GraphReport>(p.dir, "-graph", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  const refs = result.edges.filter(edge => edge.kind === "REFERENCES");
  assert.deepEqual(refs, [{
    from: "variable:" + panel + "#selected", kind: "REFERENCES", to: id,
    evidence: [{ file: panel, line: 1, column: 25 }],
  }]);
});

test("CM-MAPPING / chained calls keep both original ranges across supplemental copies", () => {
  const expression = "f()()";
  const original = "<panel>🙂 " + expression + "</panel>";
  const copy = { original: expression };
  const declaration = "declare const f: () => () => void;\n";
  const main = output(original, declaration, copy, "; ", copy, "; export {}");
  const extra = output(original, declaration, copy, "; export {}");
  using p = project({
    [panel]: original,
    "tsconfig.json": mapperConfig({ [original]: { ...main, supplemental: [extra] } }),
  });
  const result = report<GraphReport>(p.dir, "-graph", "-include-unresolved", optIn);
  const calls = result.unresolved?.filter(record => record.file === panel);
  const site = { file: panel, line: 1, column: 11, endLine: 1, kind: "CALLS", reason: "no-local-target" };
  assert.deepEqual(calls, [
    { ...site, endColumn: 14, destination: "unknown" },
    { ...site, endColumn: 16, destination: "dynamic", evidence: { basis: "runtime-value" } },
  ]);
});
