import { SyntaxKind } from "typescript/ast";
import { isAccessExpression, isBinaryExpression, isEnumDeclaration } from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../../graph/source-identity.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { outerExpression } from "../../syntax/typescript-ast.ts";
import { isAwaitedImportMember, isNamespaceReference } from "../../syntax/typescript-bindings.ts";
import type { SourceDeclarations, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { accessKinds, isFunctionValue, type AccessKind } from "./typescript-value-access.ts";
import { bindValueReferences } from "./typescript-value-bindings.ts";
import { collectValueReferences, type ValueReference } from "./typescript-value-references.ts";

function resolveValueRelationship(
  reference: ValueReference,
  target: Symbol,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
) {
  const { name, expression } = reference;
  const member = reference.kind === "member" ? reference : undefined;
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
    if (member && !isNamespaceReference(member.receiver, checker)
      && !isAwaitedImportMember(member.receiver, member.key, target, checker)) return;
    kinds = ["REFERENCES"];
    for (const handle of target.declarations) {
      const symbol = index.resolveDeclaration(handle)?.symbol;
      if (symbol?.kind === "function") targetIds.add(symbol.id);
    }
  } else if (target.flags & SymbolFlags.Class) {
    const value = outerExpression(expression);
    const parent = value.parent;
    if (!parent) return;
    const staticAccess = isAccessExpression(parent) && parent.expression === value;
    const instanceCheck = isBinaryExpression(parent) && parent.operatorToken.kind === SyntaxKind.InstanceOfKeyword
      && parent.right === value;
    if (!staticAccess && !instanceCheck) return;
    kinds = ["READS"];
    for (const handle of target.declarations) {
      const symbol = index.resolveDeclaration(handle)?.symbol;
      if (symbol?.kind === "class") targetIds.add(symbol.id);
    }
  } else if ((member || destructured) && (target.flags & SymbolFlags.Method)) {
    if (!destructured && (!isFunctionValue(expression) || !accessKinds(expression).includes("READS"))) return;
    const method = index.resolveMember(target, "method");
    if (!method) return;
    kinds = ["REFERENCES"];
    targetIds.add(method.id);
  } else if ((member || destructured) && (target.flags & SymbolFlags.PropertyOrAccessor)) {
    kinds = destructured ? ["READS"] : accessKinds(expression);
    const property = index.resolveMember(target, "property");
    if (!property) return;
    targetIds.add(property.id);
  } else if (target.flags & SymbolFlags.Variable) {
    if (member && !isNamespaceReference(member.receiver, checker)
      && !isAwaitedImportMember(member.receiver, member.key, target, checker)) return;
    kinds = destructured ? ["READS"] : accessKinds(expression);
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
        from: from.id, kind: "READS", to: to.id, evidence: { file, ...compilerLocation(source, member.name) },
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
    for (const { reference, target: binding } of bindValueReferences(references, checker)) {
      const target = index.resolveValue(binding);
      if (!target) continue;
      const relationship = resolveValueRelationship(reference, target, checker, index);
      if (!relationship) continue;
      const { kinds, targetIds, location } = relationship;
      const evidence = { file, ...compilerLocation(source, location) };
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
