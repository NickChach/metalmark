import type { CallOrNewExpression, Expression, Node, TaggedTemplateExpression } from "typescript/ast";
import {
  isCallExpression, isClassDeclaration, isFunctionDeclaration, isIdentifier, isMethodDeclaration, isMethodSignatureDeclaration, isNewExpression,
  isTaggedTemplateExpression,
} from "typescript/ast/is";
import { CheckFlags, SignatureKind, type Checker } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { isAwaitedImportMember, isNamespaceReference, resolveAlias, resolveStaticMemberBinding } from "../../syntax/typescript-bindings.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";

function resolveNamedBinding(expression: Expression, checker: Checker) {
  if (isIdentifier(expression)) {
    return { target: resolveAlias(checker, checker.getSymbolAtLocation(expression)) };
  }
  const member = staticMemberAccess(expression);
  if (member) {
    return { target: resolveStaticMemberBinding(checker, member), member };
  }
}

export type Invocation = CallOrNewExpression | TaggedTemplateExpression;

export function isInvocation(node: Node): node is Invocation {
  return isCallExpression(node) || isNewExpression(node) || isTaggedTemplateExpression(node);
}

export function resolveTypeScriptCall(call: Invocation, checker: Checker, index: TypeScriptDeclarationIndex) {
  const callee = isTaggedTemplateExpression(call) ? call.tag : call.expression;
  const { target: binding, member: access } = resolveNamedBinding(unwrapExpression(callee), checker) ?? {};
  const target = index.resolveValue(binding);
  if (!target) return;
  const receiver = access?.receiver;
  const construction = isNewExpression(call);
  if (receiver && construction) {
    const property = index.resolveMember(target, "property");
    if (property && checker.getSignaturesOfType(checker.getTypeAtLocation(callee), SignatureKind.Construct).length) {
      return property;
    }
  }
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
  if (access && !isNamespaceReference(access.receiver, checker)
    && !isAwaitedImportMember(access.receiver, access.key, target, checker)) return;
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
