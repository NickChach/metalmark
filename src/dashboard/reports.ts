import { basename, dirname } from "node:path";
import { analyzeGitDiff } from "../analysis/git/git-diff.ts";
import { runGit } from "../analysis/git/git-repository.ts";
import { graphReport, gitDiffReport, type GitDiffReport } from "../reporting.ts";
import { buildTypeScriptGraph } from "../analysis/graph/typescript-graph.ts";
import { fileNode } from "../graph/source-identity.ts";
import type { ProjectRequest } from "../project/project-input.ts";

export function projectReport(config: ProjectRequest) {
  const graph = buildTypeScriptGraph(config, { includeUnresolved: true, includeDiagnostics: true });
  const { sourceFiles, nodes, edges, callImplementations, unresolved = [], diagnostics = [] } = graphReport(graph);
  const unresolvedCalls = unresolved.filter(site => site.kind === "CALLS");
  // A file without imports or declarations may have no graph node.
  const ids = new Set(nodes.map(node => node.id));
  const files = sourceFiles.map(fileNode).filter(node => !ids.has(node.id));
  return { name: basename(dirname(config.configFile)), nodes: [...nodes, ...files], edges, unresolvedCalls, callImplementations, diagnostics };
}

export type ComparisonReport = Omit<GitDiffReport, "configPath">;
export type ComparisonResponse = ComparisonReport | { unavailable: string };

export function comparisonReport(config: ProjectRequest): ComparisonResponse {
  try {
    runGit(dirname(config.configFile), ["rev-parse", "--verify", "HEAD"]);
  } catch {
    return { unavailable: "Git changes require a repository with at least one commit." };
  }
  const { configPath, ...report } = gitDiffReport(analyzeGitDiff(config, { base: "HEAD", head: "WORKTREE" }));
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
