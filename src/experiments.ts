export type {
  runSourceTransformation, TransformationMode, ExperimentInput,
} from "./experiments/transformations/engine/run-transformation.ts";
export { deleteTypeScriptFunction, replaceTypeScriptParameters } from "./experiments/transformations/local/function-edits.ts";
export { editTypeScriptInterfaceProperty } from "./experiments/transformations/local/interface-property.ts";
export { removeTypeScriptImport } from "./experiments/transformations/local/remove-import.ts";
export { experimentWithTypeScriptReturnType } from "./experiments/transformations/local/return-type.ts";
export { moveTypeScriptFunction } from "./experiments/transformations/move/move-function.ts";
export { renameTypeScriptFunction } from "./experiments/transformations/rename/rename-function.ts";
