import type { GlobalConstructorEvidence } from "../../src/graph/dependency-graph.ts";
import { expect, test } from "vitest";
import { verifyCallCoverage } from "./verify-call-coverage.ts";

const start = { file: "main.ts", line: 1, column: 1 };
const inner = { ...start, endLine: 1, endColumn: 7 };
const outer = { ...inner, endColumn: 9 };
const unresolved = { ...outer, destination: "dynamic", reason: "no-local-target" } as const;
const provider = { global: "TextDecoder", basis: "global-binding", destination: "standard-library" } as const;
const group = {
  ...outer, basis: "return-values" as const, resolution: "partial" as const, exhaustive: false,
  limitations: ["unknown-supplier"], candidates: [{ id: "callback", ...start, line: 2 }],
};

function fixture() {
  const calls = {
    calls: [{ ...start, callerId: "owner", calleeId: "pick" }],
    unresolvedCalls: [unresolved], callImplementations: [group],
  };
  const graph = {
    edges: [{ from: "owner", to: "pick", kind: "CALLS" as const, evidence: [start] }],
    unresolved: [{ ...unresolved, kind: "CALLS" as const, from: "owner" }],
    callImplementations: [{ ...group, from: "owner" }],
  };
  return { calls, graph };
}

test("a second owner of the inner call cannot cover a missing outer invocation", () => {
  const { calls, graph } = fixture();
  calls.calls.push({ ...calls.calls[0], callerId: "container" });
  graph.edges.push({ ...graph.edges[0], from: "container" });
  verifyCallCoverage(calls, graph, [inner, outer]);
  calls.unresolvedCalls = [];
  graph.unresolved = [];
  expect(() => verifyCallCoverage(calls, graph, [inner, outer])).toThrow(/multiplicity/);
  calls.calls.push({ ...calls.calls[0], calleeId: "callback" });
  graph.edges.push({ ...graph.edges[0], to: "callback" });
  verifyCallCoverage(calls, graph, [inner, outer]);
});

test("rejects missing and altered implementation groups while allowing graph ownership", () => {
  const { calls, graph } = fixture();
  verifyCallCoverage(calls, graph, [outer, inner]);
  for (const change of [
    { candidates: [] }, { candidates: [{ ...group.candidates[0], line: 3 }] },
    { exhaustive: true }, { resolution: "resolved" as const }, { limitations: ["analysis-limit"] },
  ]) {
    const changed = { ...graph, callImplementations: [{ ...graph.callImplementations[0], ...change }] };
    expect(() => verifyCallCoverage(calls, changed, [inner, outer])).toThrow(/implementations must agree/);
  }
  graph.callImplementations = [];
  expect(() => verifyCallCoverage(calls, graph, [inner, outer])).toThrow(/implementations must agree/);
});

test("rejects missing or inconsistent global constructor provenance", () => {
  const calls = {
    calls: [{ ...start, callerId: "owner", calleeId: "alias", globalConstructor: provider }],
    unresolvedCalls: [], callImplementations: [],
  };
  const check = (globalConstructor?: GlobalConstructorEvidence) =>
    verifyCallCoverage(calls, {
      edges: [{ kind: "CALLS", from: "owner", to: "alias", evidence: [{ ...start, globalConstructor }] }],
      unresolved: [], callImplementations: [],
    }, [inner]);
  check(provider);
  expect(() => check()).toThrow(/constructor evidence/);
  for (const change of [{ global: "TextEncoder" }, { basis: "runtime-value" as const }, { destination: "dynamic" as const }]) {
    expect(() => check({ ...provider, ...change })).toThrow(/constructor evidence/);
  }
});
