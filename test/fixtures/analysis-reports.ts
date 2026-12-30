import { buildTypeScriptGraph } from "../../src/analysis/graph/typescript-graph.ts";
import type { ProjectInput } from "../../src/project/project-input.ts";
import { resolveTypeScriptCalls } from "../../src/analysis/relationships/calls/typescript-calls.ts";
import { callsReport, graphReport as projectGraph } from "../../src/reporting.ts";

export function graphReport(config: ProjectInput, includeUnresolved = false) {
  return projectGraph(buildTypeScriptGraph(config, { includeUnresolved, includeDiagnostics: true }));
}

export function callReport(...args: Parameters<typeof resolveTypeScriptCalls>) {
  return callsReport(resolveTypeScriptCalls(...args));
}
