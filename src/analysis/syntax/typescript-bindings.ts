import { NodeFlags, SyntaxKind, type Expression, type Node } from "typescript/ast";
import { isAwaitExpression, isCallExpression, isIdentifier, isPrivateIdentifier, isStringLiteralLikeNode, isVariableDeclaration } from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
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

type MemberAccess = Pick<NonNullable<ReturnType<typeof staticMemberAccess>>, "receiver" | "key">;

export function isModuleMember(access: MemberAccess, target: Symbol, checker: Checker, index: TypeScriptDeclarationIndex) {
  return isNamespaceReference(access.receiver, checker) || importedMember(access, checker, index)?.id === target.id;
}

/** Resolve the actual export independently of any type assertion on the receiver. */
export function importedMember({ receiver, key }: MemberAccess, checker: Checker, index: TypeScriptDeclarationIndex) {
  let value = unwrapExpression(receiver);
  const seen = new Set<number>();
  while (isIdentifier(value)) {
    const binding = resolveAlias(checker, checker.getSymbolAtLocation(value));
    if (!binding || seen.has(binding.id)) return;
    if (binding.flags & SymbolFlags.Module) return resolveAlias(checker, checker.getMemberInModuleExports(binding, key));
    seen.add(binding.id);
    const declaration = binding?.valueDeclaration?.resolve();
    if (!declaration || !isVariableDeclaration(declaration) || !isIdentifier(declaration.name) || !declaration.initializer
      || !declaration.parent || !(declaration.parent.flags & NodeFlags.Const)) return;
    value = unwrapExpression(declaration.initializer);
  }
  if (!isAwaitExpression(value)) return;
  const load = unwrapExpression(value.expression);
  if (!isCallExpression(load) || load.expression.kind !== SyntaxKind.ImportKeyword) return;
  const argument = load.arguments[0];
  if (!argument) return;
  const specifier = unwrapExpression(argument);
  if (!isStringLiteralLikeNode(specifier)) return;
  const module = specifier === argument
    ? resolveAlias(checker, checker.getSymbolAtLocation(specifier))
    : index.resolveWrappedImport(specifier);
  if (!module || !(module.flags & SymbolFlags.Module)) return;
  const exported = checker.getMemberInModuleExports(module, key);
  return resolveAlias(checker, exported);
}
