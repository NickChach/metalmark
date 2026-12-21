import { NodeFlags, SyntaxKind, type Expression, type Node } from "typescript/ast";
import { isAwaitExpression, isCallExpression, isIdentifier, isPrivateIdentifier, isStringLiteralLikeNode, isVariableDeclaration } from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "./typescript-ast.ts";

export function resolveAlias(checker: Checker, binding: Symbol | undefined): Symbol | undefined {
  return binding && (binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding);
}

export function resolvesToDeclaration(checker: Checker, binding: Symbol | undefined, declaration: Node): boolean {
  return resolveAlias(checker, binding)?.declarations.some(handle => handle.resolve() === declaration) ?? false;
}

export function resolveExpressionBinding(expression: Expression, checker: Checker) {
  const value = unwrapExpression(expression);
  if (isIdentifier(value)) return { binding: resolveAlias(checker, checker.getSymbolAtLocation(value)) };
  const member = staticMemberAccess(value);
  return { binding: member && resolveStaticMemberBinding(checker, member), member };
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
  { receiver, name, key }: NonNullable<ReturnType<typeof staticMemberAccess>>,
): Symbol | undefined {
  if (isIdentifier(name) || isPrivateIdentifier(name)) return;

  // The checker may require a receiver type lookup for bracket access.
  const receiverType = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  return checker.getPropertyOfType(receiverType, key);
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

export function isModuleMember(
  { receiver, key }: NonNullable<ReturnType<typeof staticMemberAccess>>, target: Symbol, checker: Checker,
): boolean {
  return isNamespaceReference(receiver, checker) || isAwaitedImportMember(receiver, key, target, checker);
}

/** Match a member of the actual imported module, even when the receiver has a type assertion. */
function isAwaitedImportMember(
  receiver: Expression, key: string, target: Symbol, checker: Checker,
): boolean {
  let value = unwrapExpression(receiver);
  if (isIdentifier(value)) {
    const binding = checker.getSymbolAtLocation(value);
    const declaration = binding?.valueDeclaration?.resolve();
    if (!declaration || !isVariableDeclaration(declaration) || !declaration.initializer
      || !declaration.parent || !(declaration.parent.flags & NodeFlags.Const)) return false;
    value = unwrapExpression(declaration.initializer);
  }
  if (!isAwaitExpression(value)) return false;
  const load = unwrapExpression(value.expression);
  if (!isCallExpression(load) || load.expression.kind !== SyntaxKind.ImportKeyword) return false;
  const argument = load.arguments[0];
  if (!argument) return false;
  const specifier = unwrapExpression(argument);
  if (!isStringLiteralLikeNode(specifier)) return false;
  const module = resolveAlias(checker, checker.getSymbolAtLocation(specifier));
  if (!module || !(module.flags & SymbolFlags.Module)) return false;
  const exported = checker.getMemberInModuleExports(module, key);
  return resolveAlias(checker, exported)?.id === target.id;
}
