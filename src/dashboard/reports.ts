import type { AnalysisProject, queryDashboardComparison, queryDashboardProject } from "../application.ts";

export type ComparisonResponse = ReturnType<typeof queryDashboardComparison>;
export type ComparisonReport = Exclude<ComparisonResponse, { unavailable: string }>;

export interface DashboardResponses {
  "/api/project": ReturnType<typeof queryDashboardProject> | { sample: true };
  "/api/comparison": ComparisonResponse;
}

export interface ReportRequest {
  project: AnalysisProject;
  resource: keyof DashboardResponses;
}
