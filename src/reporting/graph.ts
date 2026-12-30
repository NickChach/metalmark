import type { gitGraph } from "../analysis/git/git-graph.ts";
import type { buildTypeScriptGraph } from "../analysis/graph/typescript-graph.ts";
import type { DependencyEdge, DependencyKind, graphChanges } from "../graph/dependency-graph.ts";
import type { findDependencyCycles } from "../graph/dependency-cycles.ts";
import type { findDependents, findDependentsByTarget, UnknownSymbolIdError } from "../graph/dependency-traversal.ts";
import type { ProjectReportMetadata } from "../project/typescript-project-diagnostics.ts";

/** Select public graph data explicitly. Traversal indexes and compiler working data stay internal. */
export function graphReport(graph: ReturnType<typeof buildTypeScriptGraph>) {
  const { configPath, sourceFiles, nodes, edges, parameterSignatures, unresolved, callImplementations, diagnostics, mdxSemanticDiagnostics } = graph;
  // Only experiment deltas check MDX expressions. Preserve document and mapping diagnostics.
  const excluded = mdxSemanticDiagnostics && new Set(mdxSemanticDiagnostics);
  const reported = excluded ? diagnostics?.filter(item => !excluded.has(item)) : diagnostics;
  return {
    configPath, ...(reported?.length && { diagnostics: reported }), sourceFiles,
    nodes, edges, parameterSignatures, ...(unresolved && { unresolved, callImplementations }),
  };
}

export function snapshotReport(graph: ReturnType<typeof gitGraph>) {
  return { ...graphReport(graph), snapshot: graph.snapshot };
}

export function graphDeltaReport({ addedNodeIds, removedNodeIds, addedEdges, removedEdges }: ReturnType<typeof graphChanges>) {
  const identity = ({ from, kind, to }: DependencyEdge) => ({ from, kind, to });
  return { addedNodeIds, removedNodeIds, addedEdges: addedEdges.map(identity), removedEdges: removedEdges.map(identity) };
}

export function impactReport(
  { configPath, diagnostics }: ProjectReportMetadata,
  impact: ReturnType<typeof findDependents | typeof findDependentsByTarget>,
  edgeKinds?: ReadonlySet<DependencyKind>,
) {
  return {
    configPath, ...(diagnostics && { diagnostics }), ...(edgeKinds && { edgeKinds: [...edgeKinds].sort() }),
    targetIds: impact.targetIds, ...("byTarget" in impact ? { byTarget: impact.byTarget } : { dependents: impact.dependents }),
  };
}

export function cyclesReport({ configPath, diagnostics }: ProjectReportMetadata, cycles: ReturnType<typeof findDependencyCycles>) {
  return { configPath, ...(diagnostics && { diagnostics }), cycles };
}

export function unknownSymbolReport({ configPath, diagnostics }: ProjectReportMetadata, error: UnknownSymbolIdError) {
  return { configPath, diagnostics, error: { code: "UNKNOWN_SYMBOL_ID", symbolId: error.id, message: error.message } };
}

export type GraphReport = ReturnType<typeof graphReport>;
export type SnapshotReport = ReturnType<typeof snapshotReport>;
export type GraphDeltaReport = ReturnType<typeof graphDeltaReport>;
export type ImpactReport = ReturnType<typeof impactReport>;
export type CyclesReport = ReturnType<typeof cyclesReport>;
export type UnknownSymbolReport = ReturnType<typeof unknownSymbolReport>;
