import { parseArgs } from "node:util";
import { testsForChanges, testsForSymbols } from "../analysis/test-prioritisation.ts";
import { comparisonOptions, comparisonUsage, gitComparison } from "./diff-command.ts";
import { requireProject, type ProjectCommand } from "./project-command.ts";

export const testsCommand: ProjectCommand = {
  description: "Prioritise test files for symbols or Git changes with dependency paths. Defaults to HEAD versus WORKTREE.",
  extraUsage: " [--symbol <id> ... | " + comparisonUsage + "]",
  run(command, args) {
    const { values } = parseArgs({
      args,
      options: { ...comparisonOptions, symbol: { type: "string", multiple: true } },
    });
    const config = requireProject(command, values.project);
    if (values.symbol) {
      if (values.base !== undefined || values.head !== undefined || values.patch !== undefined) {
        throw new Error("Specify either --symbol or Git comparison options.");
      }
      if (values.symbol.includes("")) throw new Error("--symbol requires a nonempty ID.");
      return { report: testsForSymbols(config, values.symbol) };
    }
    return { report: testsForChanges(config, gitComparison(values)) };
  },
};
