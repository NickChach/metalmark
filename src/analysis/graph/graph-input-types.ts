import type { DependencyRelationship } from "../../graph.ts";
import type { ProjectDiagnostic } from "../../project.ts";
import type { CallImplementation } from "../relationships/calls/typescript-call-candidates.ts";
import type { RelationshipInputs } from "../relationships/relationship-inputs.ts";
import type { ReportedSymbol } from "../symbols/typescript-inferred-types.ts";
import type { ParameterSignature } from "../symbols/typescript-parameters.ts";
import type { UnresolvedRelationship } from "./unresolved.ts";

/** IPC ownership and declaration syntax are complete, but all sites still use compiler coordinates. */
export interface CompilerGraphInputs extends RelationshipInputs {
  symbols: readonly ReportedSymbol[];
  unresolved: UnresolvedRelationship[] | undefined;
  callImplementations: CallImplementation[] | undefined;
  parameterSignatures: ParameterSignature[] | undefined;
  declarationTexts: Map<string, string[]> | undefined;
}

/** The output contract drops compiler-only relationship origins even for unmapped projects. */
export interface OriginalGraphInputs extends Omit<CompilerGraphInputs, "relationships"> {
  relationships: readonly DependencyRelationship[];
  diagnostics: readonly ProjectDiagnostic[];
}
