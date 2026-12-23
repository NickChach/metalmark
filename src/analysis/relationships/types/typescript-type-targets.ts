import { isIdentifier, isObjectLiteralExpression, isParameterDeclaration, isTypeLiteralNode } from "typescript/ast/is";
import { ObjectFlags, SignatureKind, SymbolFlags, type Checker, type NodeHandle, type Symbol, type Type } from "typescript/sync";
import { resolveAlias } from "../../syntax/typescript-bindings.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import type { TypeQueryTargetMode } from "./typescript-type-references.ts";

interface InferredTypeScope {
  visitedTypes: Set<number>;
  activeSignatures: ReadonlySet<string | number>;
}

export function* resolveTypeTargets(
  binding: Symbol | undefined,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  typeQuery?: TypeQueryTargetMode,
): Iterable<TopLevelSymbol> {
  const target = resolveAlias(checker, binding);
  if (!target) return;

  for (const handle of target.declarations) {
    if (typeQuery) {
      const variable = index.resolveVariable(handle);
      if (variable) yield variable;
      if (variable) continue;
    }
    const declaration = index.resolveDeclaration(handle);
    if (!declaration) continue;
    const { symbol, enumOwner } = declaration;
    switch (symbol.kind) {
      case "class":
      case "enum":
        if (typeQuery !== "prefix") yield symbol;
        break;
      case "interface":
      case "type-alias":
        if (!typeQuery) yield symbol;
        break;
      case "enum-member":
        if (typeQuery === "prefix") break;
        yield symbol;
        if (enumOwner) yield enumOwner;
        break;
      case "function":
      case "method":
        if (typeQuery === "value") yield symbol;
        break;
      case "property":
        // A constructor parameter property has separate parameter and property symbols.
        if (typeQuery && ((target.flags & SymbolFlags.Property) || !isParameterDeclaration.Handle(handle))) yield symbol;
        break;
    }
  }
}

export function inferredTypeTargetIds(
  type: Type, checker: Checker, index: TypeScriptDeclarationIndex,
  visitMember?: (name: string, declarations: readonly NodeHandle[]) => void,
): Set<string> {
  const targets = new Set<string>();
  const pending: { type: Type; scope: InferredTypeScope }[] = [
    { type, scope: { visitedTypes: new Set(), activeSignatures: new Set() } },
  ];

  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { type: current, scope } = entry;
    if (scope.visitedTypes.has(current.id) || current.isErrorType()) continue;
    scope.visitedTypes.add(current.id);

    const aliasedTargets = [...resolveTypeTargets(current.getAliasSymbol(), checker, index)];
    for (const target of aliasedTargets) targets.add(target.id);
    for (const argument of current.getAliasTypeArguments()) pending.push({ type: argument, scope });
    if (aliasedTargets.length) continue;

    const binding = current.getSymbol();
    const namedTargets = [...resolveTypeTargets(binding, checker, index)];
    for (const target of namedTargets) targets.add(target.id);

    if (current.isTypeReference()) {
      // Tuple labels have declaration handles but no property symbols.
      if (visitMember && current.isTupleType()) {
        for (const handle of current.getTarget().labeledElementDeclarations ?? []) {
          const label = handle?.resolve()?.name;
          if (handle && label && isIdentifier(label)) visitMember(label.text, [handle]);
        }
      }
      for (const argument of checker.getTypeArguments(current)) pending.push({ type: argument, scope });
    } else if (!namedTargets.length && (current.isUnionType() || current.isIntersectionType())) {
      for (const member of current.getTypes()) pending.push({ type: member, scope });
    } else if (binding?.declarations.some(handle => isObjectLiteralExpression.Handle(handle) || isTypeLiteralNode.Handle(handle))) {
      // Widened object literals retain their declaration even after losing the object-literal flag.
      for (const property of current.getProperties()) {
        visitMember?.(property.name, property.declarations);
        pending.push({ type: checker.getTypeOfSymbol(property), scope });
      }
    }
    if (!namedTargets.length && current.isObjectType() && (current.objectFlags & ObjectFlags.Anonymous)) {
      for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
        for (const signature of checker.getSignaturesOfType(current, kind)) {
          // Recursive generics can instantiate the same signature with a fresh type ID at each step.
          const declaration = signature.declaration;
          const origin = declaration ? JSON.stringify([declaration.path, declaration.index]) : signature.target ?? signature.id;
          if (scope.activeSignatures.has(origin)) continue;
          const signatureScope: InferredTypeScope = {
            visitedTypes: new Set(),
            activeSignatures: new Set([...scope.activeSignatures, origin]),
          };
          pending.push({ type: signature.getReturnType(), scope: signatureScope });
          for (const parameter of signature.getParameters()) {
            visitMember?.(parameter.name, parameter.declarations);
            pending.push({ type: checker.getTypeOfSymbol(parameter), scope: signatureScope });
          }
          const thisParameter = signature.getThisParameter();
          if (thisParameter) pending.push({ type: checker.getTypeOfSymbol(thisParameter), scope: signatureScope });
        }
      }
    }
  }
  return targets;
}
