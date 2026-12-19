import { dirname, resolve } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { trackTypeScriptBaseline } from "./filesystem/baseline/track-baseline.ts";
import { withExperimentOverlay } from "./filesystem/overlay/experiment-overlay.ts";
import { collectTypeScriptGraph, mergeGraphDiagnostics } from "../analysis/graph/typescript-graph.ts";
import { projectRequest, type ProjectInput } from "../project/project-input.ts";
import {
  collectTypeScriptProjectInspection, withTypeScriptProject, type TypeScriptProjectContext, type TypeScriptProjectQuery,
} from "../project/typescript-project.ts";

/** Paths can be absolute or relative to the selected tsconfig directory. */
export interface TypeScriptExperiment {
  files?: ReadonlyMap<string, string>;
  removedPaths?: ReadonlySet<string>;
}

/**
 * Analyze the current disk project and retain its observed inputs for independent experiments.
 * A changed disk input invalidates this baseline and all comparisons using it.
 */
export function createTypeScriptExperimentRunner(configFile: ProjectInput, { allowNoInputs = false } = {}) {
  const request = projectRequest(configFile);
  const configPath = request.configFile;
  const directory = dirname(configPath);
  const host = trackTypeScriptBaseline(directory);

  function analyze<T>(query: TypeScriptProjectQuery<T>, experiment?: TypeScriptExperiment): T {
    host.verify();
    try {
      if (!experiment) {
        return withTypeScriptProject<T>(request, query, {
          hostFileSystem: host.fs, inputPolicy: allowNoInputs ? "allow-empty" : "strict",
        });
      }

      const changes = Array.from(experiment.files ?? [], ([path, content]) => [resolve(directory, path), content] as const);
      const removals = new Set(Array.from(experiment.removedPaths ?? [], path => resolve(directory, path)));
      const fileSystem = createFileSystemLayer(changes, { removedPaths: [...removals] });
      return withTypeScriptProject<T>(request, query, {
        fileSystem, hostFileSystem: withExperimentOverlay(host, changes, removals), hostIncludesLayer: true, inputPolicy: "partial",
      });
    } finally {
      host.verify();
    }
  }

  return { analyze, realpath: host.fs.realpath };
}

export function createTypeScriptExperimentSession(configFile: ProjectInput) {
  const { analyze } = createTypeScriptExperimentRunner(configFile, { allowNoInputs: true });
  function collectSnapshot(context: TypeScriptProjectContext) {
    const graph = collectTypeScriptGraph(context, { includeMdxSemanticDiagnostics: true });
    const { diagnostics: projectDiagnostics, ...inspection } = collectTypeScriptProjectInspection(context);
    const diagnostics = mergeGraphDiagnostics(graph, projectDiagnostics);
    return { ...graph, ...inspection, ...(diagnostics.length > 0 ? { diagnostics } : {}) };
  }

  return {
    baseline: analyze(context => {
      const baseline = collectSnapshot(context);
      const noInputs = baseline.diagnostics?.find(({ code }) => code === "TS18003");
      if (noInputs) throw new Error(`error ${noInputs.code}: ${noInputs.message}`);
      return baseline;
    }),
    analyzeExperiment(experiment: TypeScriptExperiment) {
      return analyze(collectSnapshot, experiment);
    },
  };
}
