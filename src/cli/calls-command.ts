import { parseArgs } from "node:util";
import { queryCalls } from "../application.ts";
import { callEvidenceHelp } from "./unresolved-help.ts";
import { projectOptions, requireProject, type CommandResult, type ProjectCommand } from "./project-command.ts";

export const callsCommand: ProjectCommand = {
  description: "Resolve calls and construction sites to local symbols.\n"
    + "  -include-unresolved adds unresolvedCalls with source ranges, reasons and destinations.\n" + callEvidenceHelp,
  extraUsage: " [--include-unresolved]",
  run(command, args): CommandResult {
    const { values } = parseArgs({
      args, options: { ...projectOptions, "include-unresolved": { type: "boolean" } },
    });
    return { report: queryCalls(requireProject(command, values), values["include-unresolved"]) };
  },
};
