import { basename, dirname } from "node:path";
import { hasGitHead } from "../changes.ts";
import type { GitDiffReport } from "../reporting.ts";
import { compareChanges, queryGraph } from "../application.ts";
import { fileNode } from "../graph/source-identity.ts";
import type { ProjectRequest } from "../project.ts";

export function projectReport(config: ProjectRequest) {
  const { sourceFiles, nodes, edges, callImplementations, unresolved = [], diagnostics = [] } = queryGraph(config, true);
  const unresolvedCalls = unresolved.filter(site => site.kind === "CALLS");
  // A file without imports or declarations may have no graph node.
  const ids = new Set(nodes.map(node => node.id));
  const files = sourceFiles.map(fileNode).filter(node => !ids.has(node.id));
  return { name: basename(dirname(config.configFile)), nodes: [...nodes, ...files], edges, unresolvedCalls, callImplementations, diagnostics };
}

export type ComparisonReport = Omit<GitDiffReport, "configPath">;
export type ComparisonResponse = ComparisonReport | { unavailable: string };

export function comparisonReport(config: ProjectRequest): ComparisonResponse {
  if (!hasGitHead(dirname(config.configFile))) {
    return { unavailable: "Git changes require a repository with at least one commit." };
  }
  const { configPath, ...report } = compareChanges(config, { base: "HEAD", head: "WORKTREE" });
  return report;
}

export interface DashboardResponses {
  "/api/project": ReturnType<typeof projectReport> | { sample: true };
  "/api/comparison": ComparisonResponse;
}

export interface ReportRequest {
  project: ProjectRequest;
  resource: keyof DashboardResponses;
}
