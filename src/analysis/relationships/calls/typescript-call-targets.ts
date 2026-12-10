import type { CallOrNewExpression, Expression, TaggedTemplateExpression } from "typescript/ast";
import {
  isClassDeclaration, isFunctionDeclaration, isIdentifier, isMethodDeclaration, isMethodSignatureDeclaration, isNewExpression,
  isTaggedTemplateExpression,
} from "typescript/ast/is";
import { CheckFlags, type Checker } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { isNamespaceReference, resolveAlias, resolveStaticMemberBinding } from "../../syntax/typescript-bindings.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";

function resolveNamedBinding(expression: Expression, checker: Checker) {
  if (isIdentifier(expression)) {
    return { target: resolveAlias(checker, checker.getSymbolAtLocation(expression)) };
  }
  const member = staticMemberAccess(expression);
  if (member) {
    return { target: resolveStaticMemberBinding(checker, member), receiver: member.receiver };
  }
}

export type Invocation = CallOrNewExpression | TaggedTemplateExpression;

export function resolveTypeScriptCall(call: Invocation, checker: Checker, index: TypeScriptDeclarationIndex) {
  const callee = isTaggedTemplateExpression(call) ? call.tag : call.expression;
  const { target, receiver } = resolveNamedBinding(unwrapExpression(callee), checker) ?? {};
  if (!target) return;
  const construction = isNewExpression(call);
  let handle = target.valueDeclaration;
  if (!handle) {
    // Mapped types such as Pick retain the original declaration on a synthetic member.
    if (receiver && !construction && (target.checkFlags & CheckFlags.Mapped)) {
      return index.resolveMember(target, "method") ?? index.resolveMember(target, "property");
    }
    return;
  }

  if (!construction && receiver && (isMethodDeclaration.Handle(handle) || isMethodSignatureDeclaration.Handle(handle))) {
    const member = index.resolveMember(target, "method");
    if (!member) return;
    const method = index.resolveDeclaration(handle)?.symbol;
    return method?.id === member.id ? method : undefined;
  }
  if (receiver && !construction) {
    const property = index.resolveMember(target, "property");
    if (property) return property;
  }
  if (receiver && !isNamespaceReference(receiver, checker)) return;
  if (construction && isClassDeclaration.Handle(handle)) return index.resolveDeclaration(handle)?.symbol;
  if (!isFunctionDeclaration.Handle(handle)) return index.resolveVariable(handle);

  const declarationPath = handle.path;
  if (target.declarations.some(declaration => declaration.path !== declarationPath
    && isFunctionDeclaration.Handle(declaration))) {
    const selected = checker.getResolvedSignature(call).declaration;
    if (selected && isFunctionDeclaration.Handle(selected)
      && target.declarations.some(declaration => declaration.path === selected.path && declaration.index === selected.index)) {
      handle = selected;
    }
  }

  return index.resolveDeclaration(handle)?.symbol;
}
