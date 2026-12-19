import { parseArgs } from "node:util";
import { resolveTypeScriptCalls } from "../analysis/relationships/calls/typescript-calls.ts";
import { projectOptions, requireProject, type ProjectCommand } from "./project-command.ts";

export const callsCommand: ProjectCommand = {
  description: "Resolve calls and construction sites to local symbols.",
  extraUsage: " [--include-unresolved]",
  run(command, args) {
    const { values } = parseArgs({
      args, options: { ...projectOptions, "include-unresolved": { type: "boolean" } },
    });
    return {
      report: resolveTypeScriptCalls(requireProject(command, values), {
        includeUnresolved: values["include-unresolved"],
      }),
    };
  },
};
