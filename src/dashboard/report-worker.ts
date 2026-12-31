import { parentPort, workerData } from "node:worker_threads";
import { queryDashboardComparison, queryDashboardProject } from "../application.ts";
import type { DashboardResponses, ReportRequest } from "./reports.ts";

const { project, resource }: ReportRequest = workerData;
const report: DashboardResponses[typeof resource] = resource === "/api/project"
  ? queryDashboardProject(project)
  : queryDashboardComparison(project);
// Keep serialisation off the HTTP thread and transfer the bytes without cloning the graph.
const bytes = new TextEncoder().encode(JSON.stringify(report));
parentPort!.postMessage(bytes, [bytes.buffer]);
