import { fileNode } from "../graph/source-identity.ts";
import type { GitDiffReport } from "./changes.ts";
import type { GraphReport } from "./graph.ts";

export function dashboardProjectReport(name: string, graph: GraphReport) {
  const { sourceFiles, nodes, edges, callImplementations, unresolved = [], diagnostics = [] } = graph;
  const unresolvedCalls = unresolved.filter(site => site.kind === "CALLS");
  // A file without imports or declarations may have no graph node.
  const ids = new Set(nodes.map(node => node.id));
  const files = sourceFiles.map(fileNode).filter(node => !ids.has(node.id));
  return { name, nodes: [...nodes, ...files], edges, unresolvedCalls, callImplementations, diagnostics };
}

export function dashboardComparisonReport(diff: GitDiffReport | undefined) {
  if (!diff) return { unavailable: "Git changes require a repository with at least one commit." };
  const { configPath, ...report } = diff;
  return report;
}

export type DashboardProjectReport = ReturnType<typeof dashboardProjectReport>;
export type DashboardComparisonReport = ReturnType<typeof dashboardComparisonReport>;
