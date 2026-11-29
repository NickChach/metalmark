import type { Expression } from "typescript/ast";
import { isIdentifier } from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "./typescript-ast.ts";

export function resolveAlias(checker: Checker, binding: Symbol | undefined): Symbol | undefined {
  return binding && (binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding);
}

export function isNamespaceReference(expression: Expression, checker: Checker): boolean {
  let receiver = unwrapExpression(expression);
  for (let access = staticMemberAccess(receiver); access; access = staticMemberAccess(receiver)) {
    const binding = resolveAlias(checker, checker.getSymbolAtLocation(access.name));
    if (!binding || !(binding.flags & SymbolFlags.Module)) return false;
    receiver = unwrapExpression(access.receiver);
  }
  if (!isIdentifier(receiver)) return false;
  const binding = resolveAlias(checker, checker.getSymbolAtLocation(receiver));
  return !!binding && !!(binding.flags & SymbolFlags.Module);
}
