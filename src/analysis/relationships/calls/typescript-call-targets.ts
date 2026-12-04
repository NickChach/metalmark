import type { CallOrNewExpression, Expression, TaggedTemplateExpression } from "typescript/ast";
import {
  isClassDeclaration, isFunctionDeclaration, isIdentifier, isMethodDeclaration, isNewExpression, isTaggedTemplateExpression,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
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
  if (!target?.valueDeclaration) return;
  let handle = target.valueDeclaration;

  if (isNewExpression(call)) {
    if (receiver && !isNamespaceReference(receiver, checker)) return;
    if (isClassDeclaration.Handle(handle)) return index.resolveDeclaration(handle)?.symbol;
    return index.resolveVariable(handle);
  }

  if (receiver && isMethodDeclaration.Handle(handle)) {
    const member = index.resolveMember(target, "method");
    if (!member) return;
    const method = index.resolveDeclaration(handle)?.symbol;
    return method?.id === member.id ? method : undefined;
  }
  if (receiver && !isNamespaceReference(receiver, checker)) return;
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
