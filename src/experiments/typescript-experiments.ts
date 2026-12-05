import { dirname, resolve } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { trackTypeScriptBaseline } from "./typescript-baseline-filesystem.ts";
import { withExperimentOverlay } from "./typescript-experiment-filesystem.ts";
import { collectTypeScriptGraph } from "../analysis/typescript-graph.ts";
import { collectTypeScriptProjectInspection, withTypeScriptProject } from "../project/typescript-project.ts";

/** Paths can be absolute or relative to the selected tsconfig directory. */
export interface TypeScriptExperiment {
  files?: ReadonlyMap<string, string>;
  removedPaths?: ReadonlySet<string>;
}

/**
 * Analyze the current disk project and retain its observed inputs for independent experiments.
 * A changed disk input invalidates this baseline and all comparisons using it.
 */
export function createTypeScriptExperimentSession(configFile: string) {
  const configPath = resolve(configFile);
  const directory = dirname(configPath);
  const host = trackTypeScriptBaseline(directory);

  function analyze(experiment?: {
    changes: readonly (readonly [string, string])[];
    removals: ReadonlySet<string>;
  }) {
    host.verify();
    try {
      const fileSystem = experiment && createFileSystemLayer(experiment.changes, { removedPaths: [...experiment.removals] });
      const hostFileSystem = experiment ? withExperimentOverlay(host.fs, experiment.changes, experiment.removals) : host.fs;
      return withTypeScriptProject(configPath, context => ({
        ...collectTypeScriptGraph(context),
        ...collectTypeScriptProjectInspection(context),
      }), fileSystem, hostFileSystem);
    } finally {
      host.verify();
    }
  }

  return {
    baseline: analyze(),
    analyzeExperiment({ files, removedPaths }: TypeScriptExperiment) {
      const changes = Array.from(files ?? [], ([path, content]) => [resolve(directory, path), content] as const);
      const removals = new Set(Array.from(removedPaths ?? [], path => resolve(directory, path)));
      return analyze({ changes, removals });
    },
  };
}
