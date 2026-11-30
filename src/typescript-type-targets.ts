import { isObjectLiteralExpression, isTypeLiteralNode } from "typescript/ast/is";
import type { Checker, Symbol, Type } from "typescript/sync";
import { resolveAlias } from "./typescript-bindings.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";

export type TypeQueryTargetMode = "value" | "prefix";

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
        if (typeQuery) yield symbol;
        break;
    }
  }
}

export function inferredTypeTargetIds(type: Type, checker: Checker, index: TypeScriptDeclarationIndex): Set<string> {
  const targets = new Set<string>();
  const visited = new Set<number>();
  const pending = [type];

  for (let current = pending.pop(); current; current = pending.pop()) {
    if (visited.has(current.id) || current.isErrorType()) continue;
    visited.add(current.id);

    const aliasedTargets = [...resolveTypeTargets(current.getAliasSymbol(), checker, index)];
    for (const target of aliasedTargets) targets.add(target.id);
    for (const argument of current.getAliasTypeArguments()) pending.push(argument);
    if (aliasedTargets.length) continue;

    const binding = current.getSymbol();
    const namedTargets = [...resolveTypeTargets(binding, checker, index)];
    for (const target of namedTargets) targets.add(target.id);

    if (current.isTypeReference()) {
      for (const argument of checker.getTypeArguments(current)) pending.push(argument);
    } else if (!namedTargets.length && (current.isUnionType() || current.isIntersectionType())) {
      for (const member of current.getTypes()) pending.push(member);
    } else if (binding?.declarations.some(handle => isObjectLiteralExpression.Handle(handle) || isTypeLiteralNode.Handle(handle))) {
      // Widened object literals retain their declaration even after losing the object-literal flag.
      for (const property of current.getProperties()) pending.push(checker.getTypeOfSymbol(property));
    }
  }
  return targets;
}
