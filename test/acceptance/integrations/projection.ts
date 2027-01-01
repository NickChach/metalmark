import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { originalGraphInputs } from "../../../src/analysis/source-mapping/relationship-projection.ts";
import { collectGraphInputs } from "../../../src/analysis/graph/graph-inputs.ts";
import { resolveTypeScriptCalls } from "../../../src/analysis/relationships/calls/typescript-calls.ts";
import type { UnresolvedCall } from "../../../src/analysis/relationships/calls/call-destination.ts";
import { collectTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { withTypeScriptProject } from "../../../src/project/compiler.ts";
import { mapperConfig, output } from "../content-mappers/mapping-project.ts";
import { config, id, panel, project } from "../content-mappers/project.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeIntegrationProject } from "./fixtures.ts";

export type { collectGraphInputs, originalGraphInputs };

const options = { includeDeclarationTexts: true } as const;
type Inputs = ReturnType<typeof collectGraphInputs> | ReturnType<typeof originalGraphInputs>;

function calls(inputs: Inputs) {
  return inputs.relationships.filter(edge => edge.kind === "CALLS").map(({ from, to, evidence }) =>
    [from, to, evidence.file, evidence.line, evidence.column]);
}

test("unmapped TypeScript keeps compiler identities and positions", () => {
  using dir = createTempDirectory("projection");
  withTypeScriptProject(writeIntegrationProject(dir.path, "typescript"), context => {
    const raw = collectGraphInputs(context, options);
    const file = "src/main.ts";
    const quote = "function:" + file + "#quote";
    assert.deepEqual(calls(raw), [[quote, id, file, 2, 34]]);
    assert.ok(raw.declarationTexts?.get(quote)?.length);
    assert.deepEqual(originalGraphInputs(context, raw), { ...raw, diagnostics: [] });
  });
});

test("supplemental declarations, signatures and calls share one original identity", () => {
  const script = 'import { price } from "./money"\nexport function quote(n: number) { return price(n) }\n';
  const document = "<panel>\n\n<script>\n" + script + "</script>";
  const mapped = { ...output(document, "export {}"), supplemental: [output(document, "\n", { original: script })] };
  const control = "src/control.ts";
  using p = project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: mapped }),
    [control]: script,
  });
  withTypeScriptProject({ configFile: join(p.dir, "tsconfig.json"), runExternalCode: true }, context => {
    const raw = collectGraphInputs(context, options);
    const owner = (file: string) => "function:" + file + "#quote";
    const syntax = raw.declarationTexts?.get(owner(control));
    assert.ok(syntax?.length);
    // The dependency count must be anchored to the price token before offsets change.
    assert.match(syntax[0], /"price",1,/);
    function check(inputs: Inputs, file: string, line: number) {
      const expected = [[control, 2], [file, line]] as const;
      const quotes = inputs.symbols.filter(symbol => symbol.name === "quote");
      const signatures = inputs.parameterSignatures?.filter(signature => signature.name === "quote");
      assert.equal(quotes.length, 2);
      assert.equal(signatures?.length, 2);
      assert.equal(calls(inputs).length, 2);
      for (const [source, row] of expected) {
        const key = owner(source);
        assert.deepEqual(quotes.filter(s => s.id === key).map(s => [s.file, s.line, s.column]), [[source, row, 17]]);
        assert.deepEqual(signatures?.filter(s => s.file === source).map(s => [s.ownerIds, s.line, s.column]),
          [[[key], row, 1]]);
        assert.deepEqual(calls(inputs).filter(([from]) => from === key), [[key, id, source, row, 43]]);
        assert.deepEqual(inputs.declarationTexts?.get(key), syntax);
      }
    }
    const virtual = panel + ".0.ts";
    check(raw, virtual, 3);
    const projected = originalGraphInputs(context, raw);
    check(projected, panel, 5);
    assert.equal(projected.declarationTexts?.has(owner(virtual)), false);

    const graph = collectTypeScriptGraph(context, options);
    assert.deepEqual(graph.parameterSignatures, projected.parameterSignatures);
    assert.deepEqual(graph.declarationTexts, projected.declarationTexts);
    assert.deepEqual(graph.edges.filter(edge => edge.kind === "CALLS" && edge.from !== owner(control)), [
      { from: owner(panel), kind: "CALLS", to: id, evidence: [{ file: panel, line: 5, column: 43 }] },
    ]);
  });
});

test("Electron owns Vue script calls before template reconciliation", () => {
  using dir = createTempDirectory("projection");
  withTypeScriptProject(writeIntegrationProject(dir.path, "mixed"), context => {
    const file = "src/Quote.vue";
    const handler = "ipc-handler:" + file + "#invoke:quote";
    const module = "file:" + file;
    const handlers = (inputs: Inputs) => inputs.moduleNodes.flatMap(node =>
      node.kind === "ipc-handler" ? [[node.id, node.file, node.line, node.column]] : []);
    const raw = collectGraphInputs(context, options);
    assert.deepEqual(handlers(raw), [[handler, file, 3, 16]]);
    assert.deepEqual(calls(raw), [[handler, id, file, 3, 31], [module, id, file, 4, 1]]);
    const projected = originalGraphInputs(context, raw);
    assert.deepEqual(handlers(projected), [[handler, file, 4, 16]]);
    assert.deepEqual(calls(projected), [
      [handler, id, file, 4, 31], [module, id, file, 5, 1], [module, id, file, 7, 14],
    ]);
  });
});

test("MDX restores call and semantic diagnostic positions in the same expression", () => {
  const file = "src/Quote.mdx";
  using p = project({
    "tsconfig.json": JSON.stringify({ compilerOptions: config.compilerOptions, include: config.include }),
    [file]: 'import { price } from "./money"\n\n# Quote\n\n{price("wrong")}\n',
  });
  withTypeScriptProject(join(p.dir, "tsconfig.json"), context => {
    const graph = collectTypeScriptGraph(context, { ...options, includeMdxSemanticDiagnostics: true });
    assert.deepEqual(graph.edges.filter(edge => edge.kind === "CALLS"), [
      { from: "file:" + file, kind: "CALLS", to: id, evidence: [{ file, line: 5, column: 2 }] },
    ]);
    assert.deepEqual(graph.diagnostics?.map(d => [d.code, d.file, d.line, d.column]), [["TS2345", file, 5, 8]]);
  });
});

const callback = "export function run(fn: (n: number) => number) { return fn(1) }\n";
const first = "class A { run() {} }\n";
const alternatives = "class B { run() {} }\nexport function test(service: A | B) { service.run() }\n";

function checkCallSignatures(script: string, candidates: boolean) {
  const document = "<panel>\n\n\n  " + script + "</panel>";
  const mapped = { ...output(document, "export {}"), supplemental: [output(document, "\n", { original: script })] };
  const control = "src/plain.ts";
  using p = project({ [panel]: document, [control]: script, "tsconfig.json": mapperConfig({ [document]: mapped }) });
  const input = { configFile: join(p.dir, "tsconfig.json"), runExternalCode: true };

  function check(sites: readonly UnresolvedCall[], file: string, line: number, indent: number) {
    const matches = sites.filter(site => site.file === file);
    assert.equal(matches.length, 1, file);
    const [{ evidence }] = matches;
    assert.ok(evidence);
    const signatures = candidates ? evidence.signatureCandidates : [evidence.signature];
    assert.equal(candidates ? evidence.signature : evidence.signatureCandidates, undefined);
    assert.deepEqual(signatures?.map(site => site && [site.file, site.line, site.column]), candidates
      ? [[file, line, 11 + indent], [file, line + 1, 11]]
      : [[file, line, 25 + indent]]);
    if (file === panel) assert.doesNotMatch(JSON.stringify(evidence), /compilerSpan/);
  }

  withTypeScriptProject(input, context => {
    const raw = collectGraphInputs(context, { ...options, includeUnresolved: true });
    const calls = raw.unresolved!.filter(site => site.kind === "CALLS");
    check(calls, panel + ".0.ts", 2, 0);
    check(calls, control, 1, 0);
    const projected = originalGraphInputs(context, raw).unresolved!.filter(site => site.kind === "CALLS");
    check(projected, panel, 4, 2);
    check(projected, control, 1, 0);
    check(calls, panel + ".0.ts", 2, 0);
  });
  const calls = resolveTypeScriptCalls(input, { includeUnresolved: true }).unresolvedCalls!;
  check(calls, panel, 4, 2);
  check(calls, control, 1, 0);
}

test("signature stays in compiler coordinates until call projection", () => checkCallSignatures(callback, false));
test("signatureCandidates move together during call projection", () => checkCallSignatures(first + alternatives, true));

test("an unmapped generated signature cannot leave a partial candidate set", () => {
  const document = "<panel>\n" + alternatives + "</panel>";
  using p = project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: output(document, first, { original: alternatives }) }),
  });
  const input = { configFile: join(p.dir, "tsconfig.json"), runExternalCode: true };
  const calls = resolveTypeScriptCalls(input, { includeUnresolved: true }).unresolvedCalls!;
  assert.deepEqual(calls.filter(site => site.file === panel).map(site => site.evidence), [{ basis: "ambiguous-receiver" }]);
});
