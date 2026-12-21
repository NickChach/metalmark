import type { DependencyKind, DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";

// Only type dependencies may use a declaration as their evidence instead of a syntax site.
// Keep the discriminator on the collected relationship, outside the public graph evidence.
export type CompilerTarget = Omit<DependencyRelationship, "from" | "kind"> & (
  | { kind: Exclude<DependencyKind, "TYPE_DEPENDS_ON">; origin?: "syntax" }
  | { kind: "TYPE_DEPENDS_ON"; origin: "syntax" }
  | { kind: "TYPE_DEPENDS_ON"; origin: "inferred"; evidence: { compilerSpan?: never } }
);
export type CompilerRelationship = CompilerTarget & { from: string };

export type EmitRelationship = (relationship: CompilerRelationship) => void;

/** Register a file once, and only if it owns a relationship outside a declaration. */
export function fileRelationships() {
  const nodes: FileNode[] = [];
  const relationships: CompilerRelationship[] = [];

  function forFile(file: string) {
    const ownerFile = fileNode(file);
    let registered = false;
    function emit(relationship: CompilerRelationship) {
      if (!registered && relationship.from === ownerFile.id) {
        nodes.push(ownerFile);
        registered = true;
      }
      relationships.push(relationship);
    }
    return { ownerFile, emit };
  }

  return { nodes, relationships, forFile };
}
