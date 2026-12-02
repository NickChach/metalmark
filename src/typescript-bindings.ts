import type { Expression } from "typescript/ast";
import { isIdentifier, isPrivateIdentifier } from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "./typescript-ast.ts";

export function resolveAlias(checker: Checker, binding: Symbol | undefined): Symbol | undefined {
  return binding && (binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding);
}

export function resolveStaticMemberBinding(
  checker: Checker,
  { receiver, name }: NonNullable<ReturnType<typeof staticMemberAccess>>,
): Symbol | undefined {
  const binding = checker.getSymbolAtLocation(name);
  if (binding || isIdentifier(name) || isPrivateIdentifier(name)) return resolveAlias(checker, binding);

  // The checker may not bind a bracket key at the literal node when it is wrapped in parentheses.
  const receiverType = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  return resolveAlias(checker, checker.getPropertyOfType(receiverType, name.text));
}

export function isNamespaceReference(expression: Expression, checker: Checker): boolean {
  let receiver = unwrapExpression(expression);
  for (let access = staticMemberAccess(receiver); access; access = staticMemberAccess(receiver)) {
    const binding = resolveStaticMemberBinding(checker, access);
    if (!binding || !(binding.flags & SymbolFlags.Module)) return false;
    receiver = unwrapExpression(access.receiver);
  }
  if (!isIdentifier(receiver)) return false;
  const binding = resolveAlias(checker, checker.getSymbolAtLocation(receiver));
  return !!binding && !!(binding.flags & SymbolFlags.Module);
}
