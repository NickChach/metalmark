import { NodeFlags, SyntaxKind, type Expression, type CallOrNewExpression, type Node, type TaggedTemplateExpression } from "typescript/ast";
import {
  isCallExpression, isClassDeclaration, isFunctionDeclaration, isMethodDeclaration, isMethodSignatureDeclaration, isNewExpression,
  isTaggedTemplateExpression, isIdentifier, isVariableDeclaration, isBindingElement, isObjectBindingPattern, isElementAccessExpression,
  isFunctionLikeDeclaration, isReturnStatement,
} from "typescript/ast/is";
import { CheckFlags, SignatureKind, isStringLiteralType, isNumberLiteralType, type Checker, type Symbol } from "typescript/sync";
import { importedMember, isModuleMember, resolveExpressionBinding, resolveAlias } from "../../syntax/typescript-bindings.ts";
import { isReturnedObjectMember, staticPropertyName, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";

export type Invocation = CallOrNewExpression | TaggedTemplateExpression;

export function isInvocation(node: Node): node is Invocation {
  return isCallExpression(node) || isNewExpression(node) || isTaggedTemplateExpression(node);
}

export function invocationTarget(call: Invocation) {
  return isTaggedTemplateExpression(call) ? call.tag : call.expression;
}

interface CallBinding {
  value: Expression;
  target?: Symbol;
  ambiguous?: boolean;
  access?: { receiver: Expression; key: string };
}

function memberBinding(receiver: Expression, key: string, checker: Checker): CallBinding {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  return { value: receiver, access: { receiver, key }, target: resolveAlias(checker, checker.getPropertyOfType(type, key)) };
}

function expressionBinding(expression: Expression, checker: Checker): CallBinding {
  const value = unwrapExpression(expression);
  if (value.kind === SyntaxKind.SuperKeyword) return { value, target: checker.getSymbolAtLocation(value) };
  const { binding, member } = resolveExpressionBinding(value, checker);
  if (!member && isElementAccessExpression(value) && isIdentifier(value.argumentExpression)) {
    const key = checker.getTypeAtLocation(value.argumentExpression);
    if (isStringLiteralType(key) || isNumberLiteralType(key)) {
      return memberBinding(value.expression, String(key.value), checker);
    }
  }
  return { value, access: member, target: binding };
}

// TypeScript can collapse distinct, structurally identical return objects into a single type.
const multipleReturns = new WeakMap<Node, boolean>();
function ambiguousReturn(method: Node) {
  if (!isReturnedObjectMember(method)) return false;
  let owner = method.parent;
  while (owner && !isFunctionLikeDeclaration(owner)) owner = owner.parent;
  if (!owner || !owner.body) return false;
  const cached = multipleReturns.get(owner);
  if (cached !== undefined) return cached;
  let count = 0;
  walkTypeScriptNodes([owner.body], node => {
    if (isFunctionLikeDeclaration(node)) return [];
    if (isReturnStatement(node)) count++;
  });
  multipleReturns.set(owner, count > 1);
  return count > 1;
}

/** Follow immutable local copies, retaining existing indexed variable dependencies. */
export function callBinding(call: Invocation, checker: Checker, index: TypeScriptDeclarationIndex): CallBinding {
  let current = expressionBinding(invocationTarget(call), checker);
  let seen: Set<number> | undefined;
  while (true) {
    const { access, value } = current;
    const target = index.resolveValue(current.target ?? (access && importedMember(access, checker, index)));
    const handle = target?.valueDeclaration;
    if (access && handle && isMethodDeclaration.Handle(handle) && index.resolveDeclaration(handle)) {
      const method = handle.resolve();
      if (method && ambiguousReturn(method)) return { value, access, ambiguous: true };
    }
    if (!target || !handle || access || target.declarations.length !== 1
      || (!isVariableDeclaration.Handle(handle) && !isBindingElement.Handle(handle)) || index.resolveVariable(handle)) {
      return { value, access, target };
    }
    seen ??= new Set();
    if (seen.has(target.id)) return { value };
    seen.add(target.id);
    const node = handle.resolve();
    if (node && isVariableDeclaration(node) && node.initializer && (node.parent.flags & NodeFlags.Const)) {
      current = expressionBinding(node.initializer, checker);
      continue;
    }
    if (node && isBindingElement(node) && !node.initializer && !node.dotDotDotToken && isObjectBindingPattern(node.parent)) {
      const declaration = node.parent.parent;
      const member = staticPropertyName(node.propertyName ?? node.name);
      if (member && isVariableDeclaration(declaration) && declaration.initializer && (declaration.parent.flags & NodeFlags.Const)) {
        current = memberBinding(declaration.initializer, member.key, checker);
        continue;
      }
    }
    return { value, target };
  }
}

export function resolveTypeScriptCall(
  call: Invocation, checker: Checker, index: TypeScriptDeclarationIndex, binding = callBinding(call, checker, index),
) {
  const callee = invocationTarget(call);
  const { target, access } = binding;
  if (!target) return;
  const receiver = access?.receiver;
  const construction = isNewExpression(call) || callee.kind === SyntaxKind.SuperKeyword;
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
  if (access && !isModuleMember(access, target, checker, index)) return;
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
