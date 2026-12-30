import { parseArgs } from "node:util";
import { impactEdgeKinds, queryImpact } from "../application.ts";
import { projectOptions, requireProject, type CommandResult, type ProjectCommand } from "./project-command.ts";

export const impactCommand: ProjectCommand = {
  description: "Find direct and transitive dependents of selected symbols, files, or packages.",
  extraUsage: " --symbol <id> [--symbol <id> ...] [--max-depth <n>] [--edge-kind <kind> ...] [--per-target] [--no-paths]",
  run(command, args): CommandResult {
    const { values } = parseArgs({
      args,
      options: {
        ...projectOptions,
        symbol: { type: "string", multiple: true },
        "max-depth": { type: "string" },
        "edge-kind": { type: "string", multiple: true },
        "per-target": { type: "boolean" },
        "no-paths": { type: "boolean" },
      },
    });
    const project = requireProject(command, values);
    if (!values.symbol?.length) throw new Error("The impact command requires --symbol <id>.");

    const depth = values["max-depth"];
    const maxDepth = depth === undefined ? undefined : Number(depth);
    if (depth !== undefined && (!/^\d+$/u.test(depth) || !Number.isSafeInteger(maxDepth))) {
      throw new Error("--max-depth must be a non-negative safe integer.");
    }
    const edgeKinds = values["edge-kind"]?.map(value => {
      const kind = impactEdgeKinds.find(kind => kind === value);
      if (!kind) throw new Error(`Unknown edge kind "${value}". Expected one of ${impactEdgeKinds.join(", ")}.`);
      return kind;
    });
    const report = queryImpact(project, {
      targetIds: values.symbol,
      maxDepth,
      edgeKinds: edgeKinds && new Set(edgeKinds),
      includePaths: !values["no-paths"],
      perTarget: values["per-target"],
    });
    return "error" in report ? { report, exitCode: 1 } : { report };
  },
};
