import { buildTypeScriptGraph, dependencyGraphOptions } from "../analysis/graph/typescript-graph.ts";
import { findDependencyCycles } from "../graph/dependency-cycles.ts";
import { projectCommand } from "./project-command.ts";

export const cyclesCommand = projectCommand(
  "Find circular dependencies and the relationship kinds within each component.",
  configFile => {
    const graph = buildTypeScriptGraph(configFile, { ...dependencyGraphOptions, includeDiagnostics: true });
    return { configPath: graph.configPath, diagnostics: graph.diagnostics, cycles: findDependencyCycles(graph) };
  },
);
