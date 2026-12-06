import { parseArgs } from "node:util";
import { experimentWithTypeScriptReturnType } from "../experiments/typescript-return-type-experiment.ts";
import { requireProject, type ProjectCommand } from "./project-command.ts";

export const experimentCommand: ProjectCommand = {
  description: "Compare compiler diagnostics after a hypothetical function return-type change.",
  extraUsage: " --symbol <id> --return-type <type>",
  run(command, args) {
    const { values } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        symbol: { type: "string" },
        "return-type": { type: "string" },
      },
    });
    const configFile = requireProject(command, values.project);
    if (!values.symbol) throw new Error("The experiment command requires --symbol <id>.");
    if (!values["return-type"]?.trim()) throw new Error("The experiment command requires --return-type <type>.");

    return { report: experimentWithTypeScriptReturnType(configFile, values.symbol, values["return-type"]) };
  },
};
