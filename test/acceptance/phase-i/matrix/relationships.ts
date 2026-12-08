import { isDeepStrictEqual } from "node:util";
import type { Dependent, Edge, GraphReport, Location, MatrixProject } from "./project.ts";

export function checkRelationships(
  { clean, check, fixture: { probes, transitive, price } }: MatrixProject,
  graph: GraphReport,
  nodeIds: ReadonlySet<string>,
) {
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
}
