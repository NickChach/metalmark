import { dirname, resolve } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { trackTypeScriptBaseline } from "./filesystem/baseline/track-baseline.ts";
import { withExperimentOverlay } from "./filesystem/overlay/experiment-overlay.ts";
import { collectTypeScriptGraph } from "../analysis/graph/typescript-graph.ts";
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
export function createTypeScriptExperimentRunner(configFile: string) {
  const configPath = resolve(configFile);
  const directory = dirname(configPath);
  const host = trackTypeScriptBaseline(directory);

  function analyze<T>(query: TypeScriptProjectQuery<T>, experiment?: TypeScriptExperiment): T {
    host.verify();
    try {
      if (!experiment) return withTypeScriptProject<T>(configPath, query, undefined, host.fs);

      const changes = Array.from(experiment.files ?? [], ([path, content]) => [resolve(directory, path), content] as const);
      const removals = new Set(Array.from(experiment.removedPaths ?? [], path => resolve(directory, path)));
      const fileSystem = createFileSystemLayer(changes, { removedPaths: [...removals] });
      return withTypeScriptProject<T>(configPath, query, fileSystem, withExperimentOverlay(host, changes, removals));
    } finally {
      host.verify();
    }
  }

  return { analyze, realpath: host.fs.realpath };
}

export function createTypeScriptExperimentSession(configFile: string) {
  const { analyze } = createTypeScriptExperimentRunner(configFile);
  const collectSnapshot = (context: TypeScriptProjectContext) => {
    const graph = collectTypeScriptGraph(context, { includeMdxSemanticDiagnostics: true });
    const inspection = collectTypeScriptProjectInspection(context);
    const diagnostics = [...(inspection.diagnostics ?? []), ...(graph.diagnostics ?? [])];
    return { ...graph, ...inspection, ...(diagnostics.length > 0 && { diagnostics }) };
  };

  return {
    baseline: analyze(collectSnapshot),
    analyzeExperiment(experiment: TypeScriptExperiment) {
      return analyze(collectSnapshot, experiment);
    },
  };
}
