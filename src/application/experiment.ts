import {
  type ExperimentInput, type TransformationMode, deleteTypeScriptFunction, replaceTypeScriptParameters,
  editTypeScriptInterfaceProperty, removeTypeScriptImport, experimentWithTypeScriptReturnType,
  moveTypeScriptFunction, renameTypeScriptFunction,
} from "../experiments.ts";
import { experimentReport, type ExperimentReport } from "../reporting.ts";

export type ExperimentRequest = Exclude<ExperimentInput, string>;

export type ExperimentOperation =
  | { kind: "remove-import"; location: string }
  | ({ symbol: string } & (
    | { kind: "return-type" | "parameters"; text: string }
    | { kind: "delete-function" }
    | { kind: "interface-property"; property: string; propertyType: string }
    | { kind: "rename" | "move-to"; target: string; mode: TransformationMode }
  ));

export function queryExperiment(project: ExperimentRequest, operation: ExperimentOperation): ExperimentReport {
  return experimentReport(runExperiment(project, operation));
}

function runExperiment(project: ExperimentRequest, operation: ExperimentOperation) {
  switch (operation.kind) {
    case "remove-import":
      return removeTypeScriptImport(project, operation.location);
    case "delete-function":
      return deleteTypeScriptFunction(project, operation.symbol);
    case "return-type":
      return experimentWithTypeScriptReturnType(project, operation.symbol, operation.text);
    case "parameters":
      return replaceTypeScriptParameters(project, operation.symbol, operation.text);
    case "interface-property":
      return editTypeScriptInterfaceProperty(project, operation.symbol, operation.property, operation.propertyType);
    case "rename":
      return renameTypeScriptFunction(project, operation.symbol, operation.target, operation.mode);
    case "move-to":
      return moveTypeScriptFunction(project, operation.symbol, operation.target, operation.mode);
  }
}
