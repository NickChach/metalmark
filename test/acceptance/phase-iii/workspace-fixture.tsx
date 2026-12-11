// An independent input to the production workspace mounted at /acceptance.
import { VisualiserWorkspace } from "../../../visualiser/components/visualiser-workspace/VisualiserWorkspace";
import type { VisualiserReport } from "../../../visualiser/report-model/report";

const call = {
  from: "compute", to: "cost", kind: "CALLS" as const,
  evidence: [{ file: "compute.ts", line: 5, column: 8 }, { file: "compute.ts", line: 7, column: 8 }],
};
const ref = {
  from: "compute", to: "cost", kind: "REFERENCES" as const,
  evidence: [{ file: "compute.ts", line: 9, column: 14 }],
};
const renderCall = {
  from: "render", to: "compute", kind: "CALLS" as const, evidence: [{ file: "view.ts", line: 12, column: 10 }],
};
const independentCall = {
  from: "charge", to: "cost", kind: "CALLS" as const, evidence: [{ file: "charge.ts", line: 2, column: 8 }],
};
const report: VisualiserReport = {
  repository: "fixture",
  comparison: "HEAD to working tree",
  symbols: ["cost", "compute", "charge", "render"].map(id => ({ id, name: id })),
  edges: [call, ref, renderCall, independentCall],
  dependents: [
    { id: "compute", distance: 1, path: [{ ...call, parallelEdges: [ref] }] },
    { id: "charge", distance: 1, path: [independentCall] },
    { id: "render", distance: 2, path: [renderCall, { ...call, parallelEdges: [ref] }] },
  ],
  change: {
    path: "cost.ts", status: "M", symbolId: "cost", line: 3,
    diff: [{ kind: "deletion", line: 3, text: "return 10;" }, { kind: "addition", line: 3, text: "return 15;" }],
  },
};

export default function Fixture() {
  return <VisualiserWorkspace report={report} />;
}

export function WideFixture() {
  const edges = Array.from({ length: 12 }, (_, i) => ({ ...independentCall, from: "caller" + i }));
  return <VisualiserWorkspace report={{
    ...report,
    symbols: ["cost", ...edges.map(edge => edge.from)].map(id => ({ id, name: id })),
    edges,
    dependents: edges.map(edge => ({ id: edge.from, distance: 1, path: [edge] })),
  }} />;
}
