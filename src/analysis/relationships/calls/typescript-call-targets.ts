import { NodeFlags, SyntaxKind, type Expression, type CallOrNewExpression, type Node, type TaggedTemplateExpression } from "typescript/ast";
import {
  isIdentifier, isCallExpression, isClassDeclaration, isFunctionDeclaration, isMethodDeclaration, isMethodSignatureDeclaration, isNewExpression,
  isTaggedTemplateExpression, isVariableDeclaration, isBindingElement, isElementAccessExpression, isConditionalExpression, isExportAssignment,
  isArrowFunction, isAwaitExpression, isBinaryExpression, isClassLikeDeclaration, isFunctionExpression, isParameterDeclaration,
  isPropertyDeclaration, isPropertyAssignment, isShorthandPropertyAssignment,
  isExpressionWithTypeArguments, isFunctionLikeDeclaration, isObjectLiteralExpression, isPropertySignatureDeclaration,
} from "typescript/ast/is";
import { SymbolFlags, CheckFlags, SignatureKind, TypeFlags, isStringLiteralType, isNumberLiteralType, type Checker, type Symbol } from "typescript/sync";
import { importedMember, isModuleMember, resolveAlias } from "../../syntax/typescript-bindings.ts";
import { isReturnedObjectMember, outerExpression, staticMemberAccess, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { constantMember, defaultCallable } from "./typescript-call-references.ts";
import { callValues, singleReturn } from "./typescript-call-values.ts";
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
  constructorAlias?: Symbol;
  wellKnownSymbol?: string;
  access?: { receiver: Expression; key: string };
}

function memberBinding(receiver: Expression, key: string, checker: Checker): CallBinding {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  return { value: receiver, access: { receiver, key }, target: resolveAlias(checker, checker.getPropertyOfType(type, key)) };
}

function expressionBinding(expression: Expression, checker: Checker, values: ReturnType<typeof callValues>, index: TypeScriptDeclarationIndex): CallBinding {
  const value = unwrapExpression(expression);
  if (value.kind === SyntaxKind.SuperKeyword) {
    let owner = value.parent;
    while (owner && !isClassLikeDeclaration(owner)) owner = owner.parent;
    const base = owner?.heritageClauses?.find(clause => clause.token === SyntaxKind.ExtendsKeyword)?.types[0];
    if (base && isExpressionWithTypeArguments(base)) return expressionBinding(base.expression, checker, values, index);
    return { value, target: values.raw(value) };
  }
  const member = staticMemberAccess(value);
  if (!member && isElementAccessExpression(value)) {
    const symbol = index.keys.key(value.argumentExpression);
    if (symbol) {
      const receiver = value.expression;
      const target = values.property(values.receiverType(receiver), symbol.key);
      const member = target?.valueDeclaration?.resolve();
      const owner = member?.parent;
      let ambiguous = values.changed(receiver, symbol.key, member);
      if (member && owner && isClassLikeDeclaration(owner) && index.resolveNode(owner)) {
        const actual = values.origin(receiver);
        const isStatic = member.getModifiers()?.some(m => m.kind === SyntaxKind.StaticKeyword);
        if (values.receiverClass(actual, isStatic) !== owner
          || isMethodDeclaration(member) && !member.body || isPropertyDeclaration(member) && !member.initializer) ambiguous = true;
      }
      return { value, access: { receiver, key: symbol.key }, target, wellKnownSymbol: symbol.name, ambiguous };
    }
    const key = checker.getTypeAtLocation(unwrapExpression(value.argumentExpression));
    if (isStringLiteralType(key) || isNumberLiteralType(key)) {
      return memberBinding(value.expression, String(key.value), checker);
    }
  }
  if (member && values.typeOnly(member.name)) return { value };
  return { value, access: member, target: values.valueSymbol(value) };
}

// TypeScript can collapse distinct, structurally identical return objects into a single type.
function ambiguousReturn(method: Node, checker: Checker) {
  let owner = method.parent;
  while (owner && !isFunctionLikeDeclaration(owner)) owner = owner.parent;
  return !!owner && !singleReturn(owner, checker);
}

// A guard can leave just one callable branch. Check the narrowed use, and
// reject assertions and competing functions even if their types coincide.
function narrowedCallable(call: Invocation, value: Expression, checker: Checker) {
  const kind = isNewExpression(call) ? SignatureKind.Construct : SignatureKind.Call;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(unwrapExpression(invocationTarget(call))));
  if (!checker.getSignaturesOfType(type, kind).length) return;
  if (isBinaryExpression(value) && value.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken) return value.right;
  if (!isConditionalExpression(value)) return;
  const primitive = (x: Expression) => checker.getTypeAtLocation(unwrapExpression(x)).flags & (TypeFlags.Primitive & ~TypeFlags.Void);
  if (primitive(value.whenTrue)) return value.whenFalse;
  if (primitive(value.whenFalse)) return value.whenTrue;
}

/** Follow immutable local copies, retaining existing indexed variable dependencies. */
export function callBinding(call: Invocation, checker: Checker, index: TypeScriptDeclarationIndex): CallBinding {
  const values = callValues(checker, index);
  let current = expressionBinding(invocationTarget(call), checker, values, index);
  const seen = new Set<Node>();
  while (true) {
    const { access, value } = current;
    if (current.wellKnownSymbol) {
      const member = current.target?.valueDeclaration?.resolve();
      if (access && member?.parent && isObjectLiteralExpression(member.parent)
        && values.conflicts(access.receiver, access.key, member)) current.ambiguous = true;
      return current;
    }
    if (isNewExpression(call) && isIdentifier(value)) {
      const source = values.copySource(value);
      const origin = source !== value && values.valueSymbol(source);
      if (origin && checker.resolveName(origin.name, SymbolFlags.Value)?.id === origin.id
        && origin.valueDeclaration && isVariableDeclaration.Handle(origin.valueDeclaration)) {
        // Receiver provenance needs the provider. The graph also retains the local binding.
        return { ...expressionBinding(source, checker, values, index), constructorAlias: current.target };
      }
    }
    const target = index.resolveValue(current.target ?? (access && importedMember(access, checker, index)));
    const handle = target?.valueDeclaration;
    let next;
    if (access) {
      const receiver = unwrapExpression(access.receiver);
      if (values.typeOnlyReceiver(receiver)) return { value };
      if (target && receiver !== access.receiver) {
        const original = memberBinding(receiver, access.key, checker).target ?? importedMember(access, checker, index);
        if (!original || original.id !== target.id && !original.declarations.some(a =>
          target.declarations.some(b => a.path === b.path && a.index === b.index))) return { value };
      }
      const original = handle ?? (target && (target.checkFlags & CheckFlags.Mapped) && target.declarations.length === 1
        ? target.declarations[0] : undefined);
      if (original && (isMethodDeclaration.Handle(original) || isPropertyAssignment.Handle(original)
        || isShorthandPropertyAssignment.Handle(original)) && index.resolveDeclaration(original)) {
        const member = original.resolve();
        if (member?.parent && isObjectLiteralExpression(member.parent) && values.conflicts(receiver, access.key, member)) {
          return { value, access, ambiguous: true };
        }
        if (member && isReturnedObjectMember(member)) {
          if (ambiguousReturn(member, checker)) return { value, access, ambiguous: true };
          if (isPropertyAssignment(member) && values.member(receiver, access.key) !== member.initializer) {
            return { value, access, ambiguous: true };
          }
        }
      }
      if ((!handle || isShorthandPropertyAssignment.Handle(handle) || isPropertyAssignment.Handle(handle)
        || isPropertySignatureDeclaration.Handle(handle))
        && !index.resolveMember(target, "property")) {
        next = values.member(access.receiver, access.key);
      }
    } else if (isCallExpression(value)) {
      next = values.result(value);
    } else if (isAwaitExpression(value)) {
      next = values.awaited(value);
    } else if (isElementAccessExpression(value)) {
      next = values.alternative(value);
    } else if (isConditionalExpression(value) || isBinaryExpression(value)) {
      next = values.alternative(value) ?? narrowedCallable(call, value, checker);
    } else if (handle && isParameterDeclaration.Handle(handle)) {
      const parameter = handle.resolve();
      if (parameter) next = values.argument(parameter);
    } else if (target?.declarations.length === 1 && handle && !index.resolveVariable(handle)
      && (isVariableDeclaration.Handle(handle) || isBindingElement.Handle(handle))) {
      const node = handle.resolve();
      if (node && isVariableDeclaration(node)) next = values.initializer(node);
      else if (node) {
        const copy = constantMember(node, values.argument, values.member);
        if (copy && !seen.has(node)) {
          seen.add(node);
          current = memberBinding(copy.receiver, copy.key, checker);
          continue;
        }
      }
    }
    if (!next) return { value, access, target };
    if (seen.has(next)) return { value };
    seen.add(next);
    current = expressionBinding(next, checker, values, index);
  }
}

export function resolveTypeScriptCall(
  call: Invocation, checker: Checker, index: TypeScriptDeclarationIndex, binding = callBinding(call, checker, index),
) {
  if (binding.ambiguous) return;
  if (binding.constructorAlias?.valueDeclaration) {
    const alias = index.resolveVariable(binding.constructorAlias.valueDeclaration);
    if (alias) return alias;
  }
  const callee = invocationTarget(call);
  const { target, access } = binding;
  if (isArrowFunction(binding.value) || isFunctionExpression(binding.value)) return functionTarget(binding.value, index);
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
  if (construction && index.resolveDeclaration(handle)) {
    const node = handle.resolve();
    if (node && (node.getSourceFile().isDeclarationFile || node.flags & NodeFlags.Ambient)) return;
  }
  if (isExportAssignment.Handle(handle)) {
    const node = handle.resolve();
    const fn = node && defaultCallable(node);
    return fn && index.resolveNode(fn);
  }
  if (construction && isClassDeclaration.Handle(handle)) return index.resolveDeclaration(handle)?.symbol;
  if (isFunctionExpression.Handle(handle)) {
    const fn = handle.resolve();
    return fn && functionTarget(fn, index);
  }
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

function functionTarget(fn: Node, index: TypeScriptDeclarationIndex) {
  const parent = outerExpression(fn).parent;
  if (parent && (isVariableDeclaration(parent) || isPropertyAssignment(parent) || isPropertyDeclaration(parent))) {
    return index.resolveNode(parent);
  }
  return index.resolveNode(fn);
}
