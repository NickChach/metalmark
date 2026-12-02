import type { Expression } from "typescript/ast";
import { isIdentifier, isPrivateIdentifier } from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "./typescript-ast.ts";

export function resolveAlias(checker: Checker, binding: Symbol | undefined): Symbol | undefined {
  return binding && (binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding);
}

export function resolveStaticMemberBinding(
  checker: Checker,
  access: NonNullable<ReturnType<typeof staticMemberAccess>>,
): Symbol | undefined {
  const binding = checker.getSymbolAtLocation(access.name) ?? findLiteralMemberBinding(checker, access);
  return resolveAlias(checker, binding);
}

export function findLiteralMemberBinding(
  checker: Checker,
  { receiver, name }: NonNullable<ReturnType<typeof staticMemberAccess>>,
): Symbol | undefined {
  if (isIdentifier(name) || isPrivateIdentifier(name)) return;

  // The checker can miss the literal node in wrapped or optional bracket access.
  const receiverType = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  return checker.getPropertyOfType(receiverType, name.text);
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
