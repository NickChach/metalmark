import type { runSourceTransformation, TransformationMode } from "../experiments/transformations/engine/run-transformation.ts";
import { graphDeltaReport, graphReport } from "./graph.ts";

type Transformation =
  | { kind: "return-type"; symbolId: string; returnType: string }
  | { kind: "delete-function"; symbolId: string }
  | { kind: "replace-parameters"; symbolId: string; parameters: string }
  | { kind: "edit-interface-property"; symbolId: string; property: string; propertyType: string }
  | { kind: "remove-import"; location: string }
  | { kind: "rename"; symbolId: string; newName: string; mode: TransformationMode }
  | { kind: "move"; symbolId: string; destination: string; mode: TransformationMode };

function operationFields(change: Transformation) {
  switch (change.kind) {
    case "return-type":
      // This operation has no discriminator in the existing JSON contract.
      return { symbolId: change.symbolId, returnType: change.returnType };
    case "delete-function":
      return { operation: change.kind, symbolId: change.symbolId };
    case "replace-parameters":
      return { operation: change.kind, symbolId: change.symbolId, parameters: change.parameters };
    case "edit-interface-property":
      return { operation: change.kind, symbolId: change.symbolId, property: change.property, propertyType: change.propertyType };
    case "remove-import":
      return { operation: change.kind, location: change.location };
    case "rename":
      return { operation: change.kind, symbolId: change.symbolId, newName: change.newName, mode: change.mode };
    case "move":
      return { operation: change.kind, symbolId: change.symbolId, destination: change.destination, mode: change.mode };
  }
}

export function experimentReport(result: ReturnType<typeof runSourceTransformation> & { transformation: Transformation }) {
  const { configPath, introducedDiagnostics, resolvedDiagnostics, graphDelta, graph, affectedMdxReferences, transformation } = result;
  return {
    configPath, introducedDiagnostics, resolvedDiagnostics, graphDelta: graphDeltaReport(graphDelta),
    ...(graph && { graph: graphReport(graph) }),
    ...(affectedMdxReferences && { affectedMdxReferences }),
    ...operationFields(transformation),
  };
}

export type ExperimentReport = ReturnType<typeof experimentReport>;
