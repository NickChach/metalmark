import { basename, dirname } from "node:path";
import { buildTypeScriptGraph, dependencyGraphOptions, listTypeScriptSymbols, resolveTypeScriptCalls } from "./analysis.ts";
import { analyzeGitDiff, gitGraph, hasGitHead, testsForChanges, testsForSymbols, UnknownTestTargetError, type GitComparison } from "./changes.ts";
import {
  dependencyKinds, findDependencyCycles, findDependents, findDependentsByTarget, UnknownSymbolIdError, type DependencyKind,
} from "./graph.ts";
import { inspectTypeScriptProject, isMapperFailure, type ProjectRequest } from "./project.ts";
import {
  callsReport, changeTestsReport, cyclesReport, gitDiffReport, graphReport, impactReport, inspectionReport,
  dashboardComparisonReport, dashboardProjectReport, type DashboardComparisonReport, type DashboardProjectReport,
  snapshotReport, symbolReport, symbolTestsReport, unknownSymbolReport,
  type CallsReport, type CommandReport, type CyclesReport, type GitDiffReport, type GraphReport, type ImpactReport, type InspectionReport,
  type SnapshotReport, type SymbolReport, type TestsReport, type UnknownSymbolReport,
} from "./reporting.ts";

export { queryExperiment, type ExperimentOperation, type ExperimentRequest } from "./application/experiment.ts";
export type AnalysisReport = CommandReport;
export type AnalysisProject = ProjectRequest;
export type ChangeComparison = GitComparison;

export const impactEdgeKinds = dependencyKinds;

export function isUnknownSymbolError(error: unknown): error is UnknownSymbolIdError {
  return error instanceof UnknownSymbolIdError;
}

export function inspectProject(project: AnalysisProject): InspectionReport {
  return inspectionReport(inspectTypeScriptProject(project));
}

export function querySymbols(project: AnalysisProject): SymbolReport {
  return symbolReport(listTypeScriptSymbols(project));
}

export function queryCalls(project: AnalysisProject, includeUnresolved = false): CallsReport {
  return callsReport(resolveTypeScriptCalls(project, { includeUnresolved }));
}

export function queryCycles(project: AnalysisProject): CyclesReport {
  const graph = buildTypeScriptGraph(project, { ...dependencyGraphOptions, includeDiagnostics: true });
  return cyclesReport(graph, findDependencyCycles(graph));
}

export function querySnapshot(
  project: AnalysisProject, selection: Parameters<typeof gitGraph>[1], includeUnresolved = false,
): SnapshotReport {
  return snapshotReport(gitGraph(project, selection, includeUnresolved));
}

export function queryTests(
  project: AnalysisProject, query: ChangeComparison | { targetIds: readonly string[] },
): TestsReport | UnknownSymbolReport {
  if (!("targetIds" in query)) return changeTestsReport(testsForChanges(project, query));
  try {
    return symbolTestsReport(testsForSymbols(project, query.targetIds));
  } catch (error) {
    if (!(error instanceof UnknownTestTargetError) || !error.metadata.diagnostics?.some(isMapperFailure)) throw error;
    return unknownSymbolReport(error.metadata, error);
  }
}

export function queryGraph(project: AnalysisProject, includeUnresolved = false): GraphReport {
  return graphReport(buildTypeScriptGraph(project, { includeUnresolved, includeDiagnostics: true }));
}

export function compareChanges(project: AnalysisProject, comparison: ChangeComparison): GitDiffReport {
  return gitDiffReport(analyzeGitDiff(project, comparison));
}

export function queryDashboardProject(project: AnalysisProject): DashboardProjectReport {
  return dashboardProjectReport(basename(dirname(project.configFile)), queryGraph(project, true));
}

export function queryDashboardComparison(project: AnalysisProject): DashboardComparisonReport {
  const diff = hasGitHead(dirname(project.configFile))
    ? compareChanges(project, { base: "HEAD", head: "WORKTREE" })
    : undefined;
  return dashboardComparisonReport(diff);
}

export interface ImpactQuery {
  targetIds: readonly string[];
  maxDepth?: number;
  edgeKinds?: ReadonlySet<DependencyKind>;
  includePaths?: boolean;
  perTarget?: boolean;
}

export function queryImpact(project: AnalysisProject, query: ImpactQuery): ImpactReport | UnknownSymbolReport {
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
