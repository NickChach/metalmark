import assert from "node:assert/strict";
import type { GraphReport } from "../../src/analysis/graph/typescript-graph.ts";
import type { resolveTypeScriptCalls } from "../../src/analysis/relationships/calls/typescript-calls.ts";
import type { UnresolvedCall } from "../../src/analysis/relationships/calls/call-destination.ts";

type Calls = Pick<ReturnType<typeof resolveTypeScriptCalls>, "calls" | "unresolvedCalls" | "callImplementations">;
type Graph = Pick<GraphReport, "edges" | "unresolved" | "callImplementations">;
export type Invocation = Pick<UnresolvedCall, "file" | "line" | "column" | "endLine" | "endColumn">;
const start = ({ file, line, column }: Pick<Invocation, "file" | "line" | "column">) => JSON.stringify([file, line, column]);
const span = (site: Invocation) => JSON.stringify([start(site), site.endLine, site.endColumn]);
const byRange = (a: Invocation, b: Invocation) => span(a).localeCompare(span(b));

export function verifyCallCoverage(calls: Calls, graph: Graph, invocations: Invocation[]) {
  const edge = (call: Calls["calls"][number]) => {
    const provider = call.globalConstructor;
    return JSON.stringify([start(call), call.callerId, call.calleeId, provider?.global, provider?.basis, provider?.destination]);
  };
  const edges = graph.edges.filter(e => e.kind === "CALLS");
  assert.deepEqual(edges.flatMap(e => e.evidence.map(site => edge({ callerId: e.from, calleeId: e.to, ...site }))).sort(),
    calls.calls.map(edge).sort(), "Call relationships and constructor evidence must agree");

  // Only the graph records the enclosing declaration on these two inventories.
  assert.ok(graph.callImplementations && calls.callImplementations, "Missing implementation inventory");
  const groups = graph.callImplementations.map(({ from, ...group }) => group);
  assert.deepEqual(groups.sort(byRange), [...calls.callImplementations].sort(byRange), "Call implementations must agree");
  const missing = calls.unresolvedCalls!;
  const graphSites = graph.unresolved!.flatMap(site => {
    if (site.kind !== "CALLS") return [];
    const { kind, from, ...call } = site;
    return [call];
  });
  assert.deepEqual(graphSites.sort(byRange), [...missing].sort(byRange), "Unresolved calls must agree");
  const unresolved = new Set(missing.map(span));
  assert.equal(unresolved.size, missing.length);
  const ranges = new Set(invocations.map(span));
  for (const key of unresolved) assert(ranges.has(key), "No invocation at " + key);
  for (const group of groups) assert(ranges.has(span(group)), "No invocation at " + span(group));

  // Resolved evidence has only a start. Nested calls can share it, and shared
  // owners repeat the same calls. Count occurrences separately for each owner.
  const expected = new Map<string, number>();
  for (const site of invocations) {
    if (unresolved.has(span(site))) continue;
    const key = start(site);
    expected.set(key, (expected.get(key) ?? 0) + 1);
  }
  const owners = new Map<string, Map<string, number>>();
  for (const call of calls.calls) {
    const key = start(call);
    const counts = owners.get(key) ?? new Map<string, number>();
    counts.set(call.callerId, (counts.get(call.callerId) ?? 0) + 1);
    owners.set(key, counts);
  }
  const recorded = new Map([...owners].map(([key, counts]) => [key, Math.max(...counts.values())]));
  assert.deepEqual(recorded, expected, "Resolved call multiplicity must match the remaining invocation ranges");
  return { edges, missing };
}
