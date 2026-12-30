import { parseArgs } from "node:util";
import { experimentReport } from "../reporting.ts";
import type { ExperimentInput, TransformationMode } from "../experiments/transformations/engine/run-transformation.ts";
import { deleteTypeScriptFunction, replaceTypeScriptParameters } from "../experiments/transformations/local/function-edits.ts";
import { editTypeScriptInterfaceProperty } from "../experiments/transformations/local/interface-property.ts";
import { removeTypeScriptImport } from "../experiments/transformations/local/remove-import.ts";
import { experimentWithTypeScriptReturnType } from "../experiments/transformations/local/return-type.ts";
import { moveTypeScriptFunction } from "../experiments/transformations/move/move-function.ts";
import { renameTypeScriptFunction } from "../experiments/transformations/rename/rename-function.ts";
import { unresolvedHelp } from "./unresolved-help.ts";
import { projectOptions, requireProject, type ProjectCommand } from "./project-command.ts";

const transformationFlags = {
  "return-type": { type: "string", usage: " <type>" },
  "delete-function": { type: "boolean", usage: "" },
  parameters: { type: "string", usage: " <list>" },
  "interface-property": { type: "string", usage: " <name> --property-type <type>" },
  "remove-import": { type: "string", usage: " <file>:<line>:<column>" },
  rename: { type: "string", usage: " <name> [--mode <isolated|coordinated>]" },
  "move-to": { type: "string", usage: " <file> [--mode <isolated|coordinated>]" },
} as const;

const transformationNames = Object.keys(transformationFlags) as (keyof typeof transformationFlags)[];

type ExperimentOperation =
  | { kind: "remove-import"; location: string }
  | ({ symbol: string } & (
    | { kind: "return-type" | "parameters"; text: string }
    | { kind: "delete-function" }
    | { kind: "interface-property"; property: string; propertyType: string }
    | { kind: "rename" | "move-to"; target: string; mode: TransformationMode }
  ));

function parseExperiment(command: string, args: string[]): { configFile: ExperimentInput; operation: ExperimentOperation } {
  const { values } = parseArgs({
    args,
    options: {
      ...projectOptions,
      "include-graph": { type: "boolean" },
      "include-unresolved": { type: "boolean" },
      symbol: { type: "string" },
      "property-type": { type: "string" },
      mode: { type: "string" },
      ...transformationFlags,
    },
  });
  const configFile = {
    ...requireProject(command, values),
    includeGraph: values["include-graph"], includeUnresolved: values["include-unresolved"],
  };
  if (configFile.includeUnresolved && !configFile.includeGraph) {
    throw new Error("--include-unresolved requires --include-graph for experiments.");
  }
  const selected = transformationNames.filter(name => values[name] !== undefined);
  if (selected.length !== 1) {
    throw new Error("Select exactly one experiment transformation. See metalmark --help.");
  }

  const [kind] = selected;
  const { symbol, mode } = values;
  const propertyType = values["property-type"];
  if (propertyType !== undefined && kind !== "interface-property") {
    throw new Error("--property-type requires --interface-property <name>.");
  }
  if (mode !== undefined && ((kind !== "rename" && kind !== "move-to") || (mode !== "isolated" && mode !== "coordinated"))) {
    throw new Error("--mode accepts isolated or coordinated with --rename or --move-to.");
  }
  if (kind === "remove-import") {
    if (symbol !== undefined) throw new Error("--remove-import selects its target by location.");
    return { configFile, operation: { kind, location: values[kind]! } };
  }
  if (!symbol) throw new Error("The experiment command requires --symbol <id> for this transformation.");

  // The selected flag has a defined value, including an empty parameter list.
  switch (kind) {
    case "delete-function":
      return { configFile, operation: { kind, symbol } };
    case "return-type":
    case "parameters":
      return { configFile, operation: { kind, symbol, text: values[kind]! } };
    case "interface-property":
      if (propertyType === undefined) throw new Error("--interface-property requires --property-type <type>.");
      return { configFile, operation: { kind, symbol, property: values[kind]!, propertyType } };
    case "rename":
    case "move-to":
      return { configFile, operation: { kind, symbol, target: values[kind]!, mode: mode ?? "isolated" } };
  }
}

export const experimentCommand: ProjectCommand = {
  description: "Compare compiler diagnostics and dependency graphs after a hypothetical source transformation."
    + "\n  -include-graph adds the complete edited graph alongside graphDelta and increases report size."
    + "\n  Omit it for the compact report. -include-unresolved requires -include-graph here."
    + "\n" + unresolvedHelp
    + "\n  Example: metalmark -experiment -remove-import src/app.ts:1:1 -include-graph",
  extraUsage: " [--include-graph [--include-unresolved]] [--symbol <id>] (" + transformationNames.map(name => "--" + name + transformationFlags[name].usage).join(" | ") + ")",
  run(command, args) {
    const { configFile, operation } = parseExperiment(command, args);
    return { report: experimentReport(runExperiment(configFile, operation)) };
  },
};

function runExperiment(configFile: ExperimentInput, operation: ExperimentOperation) {
  switch (operation.kind) {
    case "remove-import":
      return removeTypeScriptImport(configFile, operation.location);
    case "delete-function":
      return deleteTypeScriptFunction(configFile, operation.symbol);
    case "return-type":
      return experimentWithTypeScriptReturnType(configFile, operation.symbol, operation.text);
    case "parameters":
      return replaceTypeScriptParameters(configFile, operation.symbol, operation.text);
    case "interface-property":
      return editTypeScriptInterfaceProperty(configFile, operation.symbol, operation.property, operation.propertyType);
    case "rename":
      return renameTypeScriptFunction(configFile, operation.symbol, operation.target, operation.mode);
    case "move-to":
      return moveTypeScriptFunction(configFile, operation.symbol, operation.target, operation.mode);
  }
}
