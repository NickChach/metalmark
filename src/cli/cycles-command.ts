import { cyclesReport } from "../reporting.ts";
import { buildTypeScriptGraph, dependencyGraphOptions } from "../analysis.ts";
import { findDependencyCycles } from "../graph.ts";
import { projectCommand } from "./project-command.ts";

export const cyclesCommand = projectCommand(
  "Find circular dependencies and the relationship kinds within each component.",
  configFile => {
    const graph = buildTypeScriptGraph(configFile, { ...dependencyGraphOptions, includeDiagnostics: true });
    return cyclesReport(graph, findDependencyCycles(graph));
  },
);
