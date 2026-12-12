import { parentPort, workerData } from "node:worker_threads";
import { comparisonReport, projectReport, type ReportRequest } from "./reports.ts";

const { project, resource }: ReportRequest = workerData;
const report = resource === "/api/project" ? projectReport(project) : comparisonReport(project);
// Keep serialisation off the HTTP thread and transfer the bytes without cloning the graph.
const bytes = new TextEncoder().encode(JSON.stringify(report));
parentPort!.postMessage(bytes, [bytes.buffer]);
