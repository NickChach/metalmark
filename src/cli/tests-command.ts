import { parseArgs } from "node:util";
import { changeTestsReport, symbolTestsReport } from "../reporting.ts";
import { testsForChanges, testsForSymbols, UnknownTestTargetError } from "../analysis/test-prioritisation.ts";
import { isMapperFailure } from "../project/content-mappers/mapper-diagnostics.ts";
import { comparisonOptions, comparisonUsage, gitComparison } from "./diff-command.ts";
import { requireProject, unknownSymbolResult, type ProjectCommand } from "./project-command.ts";

export const testsCommand: ProjectCommand = {
  description: "Prioritise test files for symbols or Git changes with dependency paths. Defaults to HEAD versus WORKTREE.",
  extraUsage: " [--symbol <id> ... | " + comparisonUsage + "]",
  run(command, args) {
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
      try {
        return { report: symbolTestsReport(testsForSymbols(config, values.symbol)) };
      } catch (error) {
        if (!(error instanceof UnknownTestTargetError) || !error.metadata.diagnostics?.some(isMapperFailure)) throw error;
        return unknownSymbolResult(error, error.metadata);
      }
    }
    return { report: changeTestsReport(testsForChanges(config, gitComparison(values))) };
  },
};
