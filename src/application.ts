import { buildTypeScriptGraph, dependencyGraphOptions } from "./analysis.ts";
import { analyzeGitDiff, type GitComparison } from "./changes.ts";
import { findDependents, findDependentsByTarget, UnknownSymbolIdError, type DependencyKind } from "./graph.ts";
import type { ProjectRequest } from "./project.ts";
import {
  gitDiffReport, graphReport, impactReport, unknownSymbolReport,
  type GitDiffReport, type GraphReport, type ImpactReport, type UnknownSymbolReport,
} from "./reporting.ts";

export function queryGraph(project: ProjectRequest, includeUnresolved = false): GraphReport {
  return graphReport(buildTypeScriptGraph(project, { includeUnresolved, includeDiagnostics: true }));
}

export function compareChanges(project: ProjectRequest, comparison: GitComparison): GitDiffReport {
  return gitDiffReport(analyzeGitDiff(project, comparison));
}

export interface ImpactQuery {
  targetIds: readonly string[];
  maxDepth?: number;
  edgeKinds?: ReadonlySet<DependencyKind>;
  includePaths?: boolean;
  perTarget?: boolean;
}

export function queryImpact(project: ProjectRequest, query: ImpactQuery): ImpactReport | UnknownSymbolReport {
  const graph = buildTypeScriptGraph(project, { ...dependencyGraphOptions, includeDiagnostics: true });
  const { targetIds, maxDepth, edgeKinds, includePaths, perTarget } = query;
  const options = { edgeKinds, includePaths };
  try {
    const impact = perTarget
      ? findDependentsByTarget(graph, targetIds, maxDepth, options)
      : findDependents(graph, targetIds, maxDepth, options);
    return impactReport(graph, impact, edgeKinds);
  } catch (error) {
    // Preserve diagnostics when an incomplete graph cannot resolve the requested target.
    if (!(error instanceof UnknownSymbolIdError) || !graph.diagnostics) throw error;
    return unknownSymbolReport(graph, error);
  }
}
