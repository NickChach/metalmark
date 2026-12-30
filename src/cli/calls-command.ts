import { parseArgs } from "node:util";
import { callsReport } from "../reporting.ts";
import { resolveTypeScriptCalls } from "../analysis/relationships/calls/typescript-calls.ts";
import { callEvidenceHelp } from "./unresolved-help.ts";
import { projectOptions, requireProject, type ProjectCommand } from "./project-command.ts";

export const callsCommand: ProjectCommand = {
  description: "Resolve calls and construction sites to local symbols.\n"
    + "  -include-unresolved adds unresolvedCalls with source ranges, reasons and destinations.\n" + callEvidenceHelp,
  extraUsage: " [--include-unresolved]",
  run(command, args) {
    const { values } = parseArgs({
      args, options: { ...projectOptions, "include-unresolved": { type: "boolean" } },
    });
    return {
      report: callsReport(resolveTypeScriptCalls(requireProject(command, values), {
        includeUnresolved: values["include-unresolved"],
      })),
    };
  },
};
