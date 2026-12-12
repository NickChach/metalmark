import type { Node, SourceFile } from "typescript/ast";
import { isBindingElement, isVariableDeclaration } from "typescript/ast/is";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode } from "../../graph/source-identity.ts";
import type { SourceDeclarations } from "../symbols/typescript-declaration-index.ts";
import { bindingElementOwners, bindingSiteOwners } from "../syntax/typescript-binding-patterns.ts";

export function ipcSiteOwners(node: Node, { file, declarations }: SourceDeclarations) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    const owners = declarations.get(parent);
    if (!owners) continue;
    if (owners.length > 1 && isVariableDeclaration(parent)) {
      if (isBindingElement(node)) {
        const bindingOwners = bindingElementOwners(node, parent.name, owners);
        if (bindingOwners) return bindingOwners;
      }
      return bindingSiteOwners(node, parent, owners);
    }
    return owners;
  }
  return [fileNode(file)];
}

type Scope = { start: number; end: number; ids: Set<string>; owners: ReadonlySet<string>; preserveOwner: boolean };

export function ipcOwnership(isEventChannel: (id: string) => boolean) {
  const files = new Map<string, { source: SourceFile; scopes: Scope[] }>();

  function getFile(file: string, source: SourceFile) {
    let entry = files.get(file);
    if (!entry) {
      entry = { source, scopes: [] };
      files.set(file, entry);
    }
    return entry;
  }

  return {
    add(file: string, source: SourceFile, node: Node, id: string, owners: readonly { id: string }[], preserveOwner = false) {
      const { scopes } = getFile(file, source);
      const start = node.getStart(source);
      let scope = scopes.find(candidate => candidate.start === start && candidate.end === node.end);
      if (!scope) {
        scope = { start, end: node.end, ids: new Set(), owners: new Set(owners.map(owner => owner.id)), preserveOwner };
        scopes.push(scope);
      }
      scope.ids.add(id);
    },
    apply(relationships: readonly DependencyRelationship[]) {
      if (!files.size) return relationships;
      return relationships.flatMap(relationship => {
        if (relationship.kind === "TESTS" || relationship.kind === "IMPORTS") return [relationship];
        const { file, line, column } = relationship.evidence;
        const entry = files.get(file);
        if (!entry) return [relationship];
        // An event channel depends on its publisher. Other dependencies point away from their owner.
        const owner = relationship.evidence.ipc?.role === "send" && isEventChannel(relationship.from) ? "to" : "from";
        const offset = entry.source.getPositionOfLineAndCharacter(line - 1, column - 1);
        let match: Scope | undefined;
        for (const scope of entry.scopes) {
          if (offset >= scope.start && offset < scope.end && scope.owners.has(relationship[owner])
            && (!match || scope.start >= match.start && scope.end <= match.end)) match = scope;
        }
        if (!match) return [relationship];
        const owned = Array.from(match.ids, id => ({ ...relationship, [owner]: id }));
        return match.preserveOwner ? [relationship, ...owned] : owned;
      });
    },
  };
}
