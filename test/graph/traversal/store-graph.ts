import { buildDependencyGraph, type DependencyRelationship } from "../../../src/graph/dependency-graph.ts";

const nodes = ["price", "tax", "checkout", "invoice", "entry", "receipt", "isolated"].map(id => ({ id }));
const relationships = [
  ["price", "price"],
  ["price", "entry"],
  ["price", "tax"],
  ["checkout", "price"],
  ["invoice", "price"],
  ["invoice", "tax"],
  ["entry", "invoice"],
  ["entry", "checkout"],
  ["receipt", "invoice"],
  ["receipt", "tax"],
].map<DependencyRelationship>(([from, to], index) => ({
  from,
  kind: "CALLS",
  to,
  evidence: { file: "store.ts", line: index + 1, column: 3 },
}));

export function buildStoreGraph(additionalRelationships: readonly DependencyRelationship[] = []) {
  return buildDependencyGraph(nodes, [...relationships, ...additionalRelationships]);
}
