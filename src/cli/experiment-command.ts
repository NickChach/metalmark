import { parseArgs } from "node:util";
import {
  deleteTypeScriptFunction, editTypeScriptInterfaceProperty, removeTypeScriptImport, replaceTypeScriptParameters,
} from "../experiments/transformations/typescript-local-transformations.ts";
import { moveTypeScriptFunction } from "../experiments/transformations/typescript-move-experiment.ts";
import { experimentWithTypeScriptReturnType } from "../experiments/transformations/typescript-return-type-experiment.ts";
import { renameTypeScriptFunction } from "../experiments/transformations/typescript-rename-experiment.ts";
import { requireProject, type ProjectCommand } from "./project-command.ts";

export const experimentCommand: ProjectCommand = {
  description: "Compare compiler diagnostics and dependency graphs after a hypothetical source transformation.",
  extraUsage: " [--symbol <id>] (--return-type <type> | --delete-function | --parameters <list> |"
    + " --interface-property <name> --property-type <type> | --remove-import <file>:<line>:<column>"
    + " | --rename <name> [--mode <isolated|coordinated>] | --move-to <file> [--mode <isolated|coordinated>])",
  run(command, args) {
    const { values } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        symbol: { type: "string" },
        "return-type": { type: "string" },
        "delete-function": { type: "boolean" },
        parameters: { type: "string" },
        "interface-property": { type: "string" },
        "property-type": { type: "string" },
        "remove-import": { type: "string" },
        rename: { type: "string" },
        mode: { type: "string" },
        "move-to": { type: "string" },
      },
    });
    const configFile = requireProject(command, values.project);
    const { symbol, parameters, rename, mode } = values;
    const returnType = values["return-type"];
    const deleteFunction = values["delete-function"];
    const property = values["interface-property"];
    const propertyType = values["property-type"];
    const removeImport = values["remove-import"];
    const moveTo = values["move-to"];
    const operations = [returnType, deleteFunction, parameters, property, removeImport, rename, moveTo];
    if (operations.filter(value => value !== undefined).length !== 1) {
      throw new Error("Select exactly one experiment transformation. See metalmark --help.");
    }
    if (propertyType !== undefined && property === undefined) {
      throw new Error("--property-type requires --interface-property <name>.");
    }
    if (mode !== undefined && ((rename === undefined && moveTo === undefined) || (mode !== "isolated" && mode !== "coordinated"))) {
      throw new Error("--mode accepts isolated or coordinated with --rename or --move-to.");
    }
    if (removeImport !== undefined) {
      if (symbol !== undefined) throw new Error("--remove-import selects its target by location.");
      return { report: removeTypeScriptImport(configFile, removeImport) };
    }
    if (!symbol) throw new Error("The experiment command requires --symbol <id> for this transformation.");
    if (moveTo !== undefined) return { report: moveTypeScriptFunction(configFile, symbol, moveTo, mode ?? "isolated") };
    if (rename !== undefined) return { report: renameTypeScriptFunction(configFile, symbol, rename, mode ?? "isolated") };
    if (deleteFunction) return { report: deleteTypeScriptFunction(configFile, symbol) };
    if (parameters !== undefined) return { report: replaceTypeScriptParameters(configFile, symbol, parameters) };
    if (property !== undefined) {
      if (propertyType === undefined) throw new Error("--interface-property requires --property-type <type>.");
      return { report: editTypeScriptInterfaceProperty(configFile, symbol, property, propertyType) };
    }
    return { report: experimentWithTypeScriptReturnType(configFile, symbol, returnType ?? "") };
  },
};
