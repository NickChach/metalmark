import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { SyntaxKind, type Node } from "typescript/ast";
import { isCallExpression } from "typescript/ast/is";
import { API } from "typescript/sync";
import type { GraphReport } from "../../src/analysis/graph/typescript-graph.ts";
import type { resolveTypeScriptCalls } from "../../src/analysis/relationships/calls/typescript-calls.ts";
import type { UnresolvedCall } from "../../src/analysis/relationships/calls/call-destination.ts";
import { runCli } from "../fixtures/run-cli.ts";

// Measure one native TypeScript checkout with both CLI commands. Count actual
// invocations separately from owners, edges, and selected signature declarations.
const root = resolve(import.meta.dirname, "../..");
const project = resolve(process.argv[2] ?? "tsconfig.json");
function report(command: string) {
  const result = runCli(resolve(root, "src/cli.ts"), root, [command, "-include-unresolved", "-project", project], 180_000);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.diagnostics ?? [], []);
  return output;
}

const calls: ReturnType<typeof resolveTypeScriptCalls> = report("-calls");
const graph: GraphReport = report("-graph");
const start = ({ file, line, column }: Pick<UnresolvedCall, "file" | "line" | "column">) => JSON.stringify([file, line, column]);
const span = (site: Pick<UnresolvedCall, "file" | "line" | "column" | "endLine" | "endColumn">) =>
  JSON.stringify([start(site), site.endLine, site.endColumn]);
const edge = (call: typeof calls.calls[number]) => JSON.stringify([start(call), call.callerId, call.calleeId]);
const edges = graph.edges.filter(e => e.kind === "CALLS");
assert.deepEqual(edges.flatMap(e => e.evidence.map(site => edge({ callerId: e.from, calleeId: e.to, ...site }))).sort(),
  calls.calls.map(edge).sort());

const missing = calls.unresolvedCalls!;
const graphSites = graph.unresolved!.flatMap(site => {
  if (site.kind !== "CALLS") return [];
  const { kind, from, ...call } = site;
  return [call];
});
const byRange = (a: UnresolvedCall, b: UnresolvedCall) => span(a).localeCompare(span(b));
assert.deepEqual(graphSites.sort(byRange), [...missing].sort(byRange), "The two inventories must cover the same sites");
const unresolved = new Set(missing.map(span));
assert.equal(unresolved.size, missing.length);
const recorded = new Set(calls.calls.map(start));
const invocations = new Set<string>();
const linked = new Set<string>();

using api = new API();
for (const file of graph.sourceFiles) {
  const text = readFileSync(resolve(dirname(project), file), "utf8");
  using parsed = api.createSourceFile(file, text);
  const source = parsed.sourceFile;
  function visit(node: Node) {
    if ((isCallExpression(node) && node.expression.kind !== SyntaxKind.ImportKeyword)
      || node.kind === SyntaxKind.NewExpression || node.kind === SyntaxKind.TaggedTemplateExpression) {
      const first = source.getLineAndCharacterOfPosition(node.getStart(source));
      const last = source.getLineAndCharacterOfPosition(node.end);
      const site = { file, line: first.line + 1, column: first.character + 1, endLine: last.line + 1, endColumn: last.character + 1 };
      const key = span(site);
      invocations.add(key);
      if (!unresolved.has(key)) {
        assert(recorded.has(start(site)), "No evidence at " + key);
        linked.add(start(site));
      }
    }
    node.forEachChild(visit);
  }
  visit(source);
}
assert.deepEqual(recorded, linked);
for (const key of unresolved) assert(invocations.has(key), "No invocation at " + key);

function counts(values: string[]) {
  const result: Record<string, number> = {};
  for (const value of values) result[value] = (result[value] ?? 0) + 1;
  return result;
}
const localSites = invocations.size - unresolved.size;
const librarySites = missing.filter(s => ["standard-library", "node-builtin", "external-dependency"].includes(s.destination)).length;
const dynamic = missing.filter(s => s.destination === "dynamic");
const selected = dynamic.filter(s => s.evidence?.signature).length;
const alternatives = dynamic.filter(s => s.evidence?.signatureCandidates?.length).length;
console.log(JSON.stringify({
  files: graph.sourceFiles.length, invocations: invocations.size,
  localSites, relationships: calls.calls.length, edges: edges.length, unresolved: missing.length,
  reasons: counts(missing.map(s => s.reason)), destinations: counts(missing.map(s => s.destination)),
  localOrLibrary: localSites + librarySites,
  dynamicEvidence: { selected, alternatives, withoutSignature: dynamic.length - selected - alternatives },
}, null, 2));
