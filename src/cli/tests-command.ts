import { parseArgs } from "node:util";
import { queryTests } from "../application.ts";
import { comparisonOptions, comparisonUsage, gitComparison } from "./diff-command.ts";
import { requireProject, type CommandResult, type ProjectCommand } from "./project-command.ts";

export const testsCommand: ProjectCommand = {
  description: "Prioritise test files for symbols or Git changes with dependency paths. Defaults to HEAD versus WORKTREE.",
  extraUsage: " [--symbol <id> ... | " + comparisonUsage + "]",
  run(command, args): CommandResult {
    const { values } = parseArgs({
      args,
      options: { ...comparisonOptions, symbol: { type: "string", multiple: true } },
    });
    const config = requireProject(command, values);
    if (values.symbol) {
      if (values.base !== undefined || values.head !== undefined || values.patch !== undefined) {
        throw new Error("Specify either --symbol or Git comparison options.");
      }
      if (values.symbol.includes("")) throw new Error("--symbol requires a nonempty ID.");
    }
    const report = queryTests(config, values.symbol ? { targetIds: values.symbol } : gitComparison(values));
    return "error" in report ? { report, exitCode: 1 } : { report };
  },
};
