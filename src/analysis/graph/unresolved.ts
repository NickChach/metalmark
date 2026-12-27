import type { UnresolvedCall } from "../relationships/calls/call-destination.ts";
import type { Node } from "typescript/ast";
import type { ImportEvidence } from "../../graph/dependency-graph.ts";
import type { CompilerSite } from "../source-mapping/source-locations.ts";
import type { SourceDeclarations } from "../symbols/typescript-declaration-index.ts";

export type UnresolvedRelationship = CompilerSite & { from?: string } & (
  | { kind: "IMPORTS"; importKind: ImportEvidence["kind"]; specifier?: string;
      reason: "computed-specifier" | "unresolved-module" | "relative-path" | "unknown-package" }
  | UnresolvedCall & { kind: "CALLS" }
);

export function enclosingDeclaration(node: Node, declarations: SourceDeclarations["declarations"]) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    const owners = declarations.get(parent);
    if (owners) return owners.length === 1 ? owners[0].id : undefined;
  }
}

export function orderedUnresolved(records: UnresolvedRelationship[]) {
  return records.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column
    || a.kind.localeCompare(b.kind)
    || (a.kind === "CALLS" && b.kind === "CALLS" ? a.endLine - b.endLine || a.endColumn - b.endColumn : 0));
}
