import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";

export type EmitRelationship = (relationship: DependencyRelationship) => void;

/** Register a file once, and only if it owns a relationship outside a declaration. */
export function fileRelationships() {
  const nodes: FileNode[] = [];
  const relationships: DependencyRelationship[] = [];

  function forFile(file: string) {
    const ownerFile = fileNode(file);
    let registered = false;
    function emit(relationship: DependencyRelationship) {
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
