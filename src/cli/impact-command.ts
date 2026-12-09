import { parseArgs } from "node:util";
import { dependencyKinds } from "../graph/dependency-graph.ts";
import { findDependents, findDependentsByTarget, UnknownSymbolIdError } from "../graph/dependency-traversal.ts";
import { requireProject, type ProjectCommand } from "./project-command.ts";
import { buildTypeScriptGraph } from "../analysis/graph/typescript-graph.ts";

export const impactCommand: ProjectCommand = {
  description: "Find direct and transitive dependents of selected symbols, files, or packages.",
  extraUsage: " --symbol <id> [--symbol <id> ...] [--max-depth <n>] [--edge-kind <kind> ...] [--per-target] [--no-paths]",
  run(command, args) {
    const { values } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        symbol: { type: "string", multiple: true },
        "max-depth": { type: "string" },
        "edge-kind": { type: "string", multiple: true },
        "per-target": { type: "boolean" },
        "no-paths": { type: "boolean" },
      },
    });
    const configFile = requireProject(command, values.project);
    if (!values.symbol?.length) throw new Error("The impact command requires --symbol <id>.");

    const depth = values["max-depth"];
    const maxDepth = depth === undefined ? undefined : Number(depth);
    if (depth !== undefined && (!/^\d+$/u.test(depth) || !Number.isSafeInteger(maxDepth))) {
      throw new Error("--max-depth must be a non-negative safe integer.");
    }
    const edgeKinds = values["edge-kind"]?.map(value => {
      const kind = dependencyKinds.find(kind => kind === value);
      if (!kind) throw new Error(`Unknown edge kind "${value}". Expected one of ${dependencyKinds.join(", ")}.`);
      return kind;
    });
    const options = {
      edgeKinds: edgeKinds && new Set(edgeKinds),
      includePaths: !values["no-paths"],
    };

    const graph = buildTypeScriptGraph(configFile, {
      includeDiagnostics: true,
      includeParameterSignatures: false,
      includeInferredTypes: false,
    });
    const findImpact = values["per-target"] ? findDependentsByTarget : findDependents;
    const metadata = { configPath: graph.configPath, diagnostics: graph.diagnostics };
    try {
      return {
        report: {
          ...metadata,
          ...(options.edgeKinds && { edgeKinds: [...options.edgeKinds].sort() }),
          ...findImpact(graph, values.symbol, maxDepth, options),
        },
      };
    } catch (error) {
      if (!(error instanceof UnknownSymbolIdError) || !graph.diagnostics) throw error;
      return {
        exitCode: 1,
        report: {
          ...metadata,
          error: { code: "UNKNOWN_SYMBOL_ID", symbolId: error.id, message: error.message },
        },
      };
    }
  },
};
