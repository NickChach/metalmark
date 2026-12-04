import { isAccessExpression, isEnumDeclaration } from "typescript/ast/is";
import { type Checker, IndexKind, type Symbol, SymbolFlags, type Type } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../../graph/source-identity.ts";
import { outerExpression, sourceLocation } from "../../syntax/typescript-ast.ts";
import { findLiteralMemberBinding, isNamespaceReference, resolveAlias } from "../../syntax/typescript-bindings.ts";
import type { SourceDeclarations, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { accessKinds, isFunctionValue, type AccessKind } from "./typescript-value-access.ts";
import { collectValueReferences, type ValueReference } from "./typescript-value-references.ts";

function* bindValueReferences(references: readonly ValueReference[], checker: Checker) {
  const ordinary = references.filter(({ kind }) => kind === "name" || kind === "member");
  const bindings = ordinary.length ? checker.getSymbolAtLocation(ordinary.map(({ name }) => name)) : [];
  let position = 0;
  for (const reference of references) {
    let binding: Symbol | undefined;
    switch (reference.kind) {
      case "destructured":
        binding = checker.getPropertyOfType(checker.getTypeAtLocation(reference.pattern), reference.key);
        break;
      case "assignment-property": {
        let type: Type | undefined = checker.getTypeAtLocation(reference.source);
        for (const segment of reference.path) {
          const receiver: Type = checker.getNonNullableType(type);
          type = checker.getTypeOfPropertyOfType(receiver, String(segment));
          if (!type && typeof segment === "number") type = checker.getIndexTypeOfType(receiver, IndexKind.Number);
          if (!type) break;
        }
        if (type) binding = checker.getPropertyOfType(checker.getNonNullableType(type), reference.key);
        break;
      }
      case "shorthand":
        binding = checker.getShorthandAssignmentValueSymbol(reference.expression);
        break;
      case "name":
        binding = bindings[position++];
        break;
      case "member":
        binding = bindings[position++] ?? findLiteralMemberBinding(checker, reference);
    }
    const target = resolveAlias(checker, binding);
    if (target) yield { reference, target };
  }
}

function resolveValueRelationship(
  reference: ValueReference,
  target: Symbol,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
) {
  const { name, expression } = reference;
  const receiver = reference.kind === "member" ? reference.receiver : undefined;
  const destructured = reference.kind === "destructured" || reference.kind === "assignment-property";
  let kinds: readonly (AccessKind | "REFERENCES")[];
  const targetIds = new Set<string>();

  if (target.flags & SymbolFlags.EnumMember) {
    if (!destructured && !accessKinds(expression).includes("READS")) return;
    kinds = ["READS"];
    for (const handle of target.declarations) {
      const declaration = index.resolveDeclaration(handle);
      if (declaration?.symbol.kind !== "enum-member") continue;
      targetIds.add(declaration.symbol.id);
      if (declaration.enumOwner) targetIds.add(declaration.enumOwner.id);
    }
  } else if (target.flags & SymbolFlags.Function) {
    if (!destructured && !isFunctionValue(expression)) return;
    if (receiver && !isNamespaceReference(receiver, checker)) return;
    kinds = ["REFERENCES"];
    for (const handle of target.declarations) {
      const symbol = index.resolveDeclaration(handle)?.symbol;
      if (symbol?.kind === "function") targetIds.add(symbol.id);
    }
  } else if (target.flags & SymbolFlags.Class) {
    const value = outerExpression(expression);
    const access = value.parent;
    if (!access || !isAccessExpression(access) || access.expression !== value) return;
    kinds = ["READS"];
    for (const handle of target.declarations) {
      const symbol = index.resolveDeclaration(handle)?.symbol;
      if (symbol?.kind === "class") targetIds.add(symbol.id);
    }
  } else if ((receiver || destructured) && (target.flags & SymbolFlags.PropertyOrAccessor)) {
    kinds = destructured ? ["READS"] : accessKinds(expression);
    const property = index.resolveMember(target, "property");
    if (!property) return;
    targetIds.add(property.id);
  } else if (target.flags & SymbolFlags.Variable) {
    if (receiver && !isNamespaceReference(receiver, checker)) return;
    kinds = accessKinds(expression);
    for (const handle of target.declarations) {
      const variable = index.resolveVariable(handle);
      if (variable) targetIds.add(variable.id);
    }
  } else {
    return;
  }
  if (!targetIds.size) return;

  const location = kinds[0] === "REFERENCES" && !destructured ? expression : name;
  return { kinds, targetIds, location };
}

function addImplicitEnumReads(
  { source, file, declarations }: SourceDeclarations,
  checker: Checker,
  relationships: DependencyRelationship[],
): void {
  for (const [node] of declarations) {
    if (!isEnumDeclaration(node)) continue;
    for (let position = 1; position < node.members.length; position++) {
      const member = node.members[position];
      if (member.initializer) continue;
      const from = declarations.get(member)?.[0];
      const to = declarations.get(node.members[position - 1])?.[0];
      if (!from || !to || typeof checker.getConstantValue(member) !== "number") continue;
      relationships.push({
        from: from.id, kind: "READS", to: to.id, evidence: { file, ...sourceLocation(source, member.name) },
      });
    }
  }
}

export function collectTypeScriptValueRelationships(checker: Checker, index: TypeScriptDeclarationIndex) {
  const nodes: FileNode[] = [];
  const relationships: DependencyRelationship[] = [];
  for (const indexedSource of index.sourceFiles()) {
    addImplicitEnumReads(indexedSource, checker, relationships);
    const { source, file } = indexedSource;
    const ownerFile = fileNode(file);
    const references = collectValueReferences(indexedSource, ownerFile);
    let hasFileEdges = false;
    for (const { reference, target } of bindValueReferences(references, checker)) {
      const relationship = resolveValueRelationship(reference, target, checker, index);
      if (!relationship) continue;
      const { kinds, targetIds, location } = relationship;
      const evidence = { file, ...sourceLocation(source, location) };
      for (const { id: from } of reference.owners) {
        if (from === ownerFile.id) hasFileEdges = true;
        for (const to of targetIds) {
          for (const kind of kinds) relationships.push({ from, kind, to, evidence });
        }
      }
    }
    if (hasFileEdges) nodes.push(ownerFile);
  }
  return { nodes, relationships };
}
