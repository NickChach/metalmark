import { SyntaxKind, type AwaitExpression, type CallExpression, type Expression, type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isArrayLiteralExpression, isArrowFunction, isAwaitExpression, isExpressionWithTypeArguments, isBlock, isCallExpression, isConditionalExpression,
  isElementAccessExpression, isFunctionDeclaration, isFunctionExpression, isFunctionLikeDeclaration, isIdentifier,
  isClassDeclaration, isConstructorDeclaration, isMethodDeclaration, isNewExpression, isObjectLiteralExpression, isParameterDeclaration,
  isPropertyAssignment, isReturnStatement, isShorthandPropertyAssignment,
  isOmittedExpression, isSpreadAssignment, isSpreadElement, isVariableDeclaration,
} from "typescript/ast/is";
import { type Symbol, isTupleType, TypeFlags, type Checker } from "typescript/sync";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import {
  outerExpression, staticMemberAccess, staticPropertyName, unwrapExpression, walkTypeScriptNodes,
} from "../../syntax/typescript-ast.ts";
import { importedMember } from "../../syntax/typescript-bindings.ts";
import { literalKeys } from "../../syntax/typescript-indexed-access.ts";
import { writtenMembers } from "./typescript-call-writes.ts";
import { callArguments } from "./typescript-call-arguments.ts";
import { branchValues, callReferences, constantMember, defaultCallable, functionBody } from "./typescript-call-references.ts";

function isAbsent(expression: Expression, checker: Checker) {
  return !!(checker.getTypeAtLocation(unwrapExpression(expression)).flags & (TypeFlags.Null | TypeFlags.Undefined));
}

function thisOwner(node: Node) {
  let owner = node.parent;
  while (owner && (!isFunctionLikeDeclaration(owner) || isArrowFunction(owner))) owner = owner.parent;
  return owner;
}

function asynchronous(fn: Node) {
  return isFunctionLikeDeclaration(fn) && fn.modifiers?.some(m => m.kind === SyntaxKind.AsyncKeyword);
}

// Cache only syntax. An edited project can reuse a tree with different type evidence.
const returns = new WeakMap<Node, readonly Expression[]>();

function returnedValues(owner: Node, checker: Checker, all = false) {
  if (!isFunctionLikeDeclaration(owner) || !owner.body) return [];
  let values = returns.get(owner);
  if (!values) {
    const expressions: Expression[] = [];
    if (!isBlock(owner.body)) expressions.push(owner.body);
    else walkTypeScriptNodes([owner.body], node => {
      if (isFunctionLikeDeclaration(node)) return [];
      if (isReturnStatement(node) && node.expression) expressions.push(node.expression);
    });
    returns.set(owner, expressions);
    values = expressions;
  }
  return all || values.length <= 1 ? values : values.filter(node => !isAbsent(node, checker));
}

/** A selected signature alone can hide structurally identical alternatives. */
export function singleReturn(owner: Node, checker: Checker) {
  const values = returnedValues(owner, checker);
  if (values.length === 1) return values[0];
}

function createCallValues(checker: Checker, index: TypeScriptDeclarationIndex) {
  const supplied = callArguments(checker, index);
  const references = callReferences(checker);
  const { copySource, typeOnlyReceiver, valueSymbol } = references;
  const cache = new Map<Expression, Expression>();

  let written: ReturnType<typeof writtenMembers> | undefined;
  function globalChanged(symbol: Symbol) {
    written ??= writtenMembers(checker, index, references);
    return written.globalChanged(symbol);
  }
  function changed(receiver: Expression, key: string, property?: Node) {
    written ??= writtenMembers(checker, index, references);
    return written(receiver, key, property);
  }

  function common(inputs: readonly Expression[] | undefined) {
    if (!inputs?.length) return;
    if (inputs.length === 1) return inputs[0];
    const first = origin(inputs[0]);
    const binding = isIdentifier(first) && valueSymbol(first);
    if (inputs.every(input => {
      const other = origin(input);
      return first === other || (binding && isIdentifier(other) && valueSymbol(other)?.id === binding.id);
    })) return first;
  }

  function argument(parameter: ParameterDeclaration, site?: CallExpression) {
    return common(supplied(parameter, site));
  }

  function propertyOf(object: Expression, key: string) {
    if (!isObjectLiteralExpression(object)) return;
    const binding = references.property(references.receiverType(object), key);
    const property = binding?.valueDeclaration?.resolve();
    if (!property || binding?.declarations.length !== 1 || changed(object, key, property)) return;
    const owner = property.parent === object ? property : object.properties.filter(isSpreadAssignment).at(-1);
    // A following computed member or spread can overwrite even a precisely typed property.
    if (!owner || object.properties.some(p => p.pos > owner.pos && (isSpreadAssignment(p) || !staticPropertyName(p.name)))) return;
    return owner;
  }

  function suppliedValue(value: Expression, call: CallExpression): Expression | undefined {
    const source = copySource(value);
    if (isCallExpression(source)) {
      // Only a call on the declaring object binds this to that object. A
      // detached method can have the same signature with a different receiver.
      const child = staticMemberAccess(unwrapExpression(source.expression));
      const access = staticMemberAccess(unwrapExpression(call.expression));
      if (child && access && unwrapExpression(child.receiver).kind === SyntaxKind.ThisKeyword) {
        const receiver = origin(access.receiver);
        const method = propertyOf(receiver, access.key);
        if (!method || method !== thisOwner(source) || changed(access.receiver, child.key)) return;
        const sibling = propertyOf(receiver, child.key);
        if (!sibling || !isMethodDeclaration(sibling) || sibling.asteriskToken || asynchronous(sibling)) return;
        return singleReturn(sibling, checker);
      }
    }
    const declaration = isIdentifier(source) && valueSymbol(source)?.valueDeclaration?.resolve();
    const access = (declaration && constantMember(declaration)) || staticMemberAccess(source);
    const input = access ? valueSymbol(copySource(access.receiver))?.valueDeclaration?.resolve() : declaration;
    if (!input || !isParameterDeclaration(input) || input.parent !== bodyOf(call.expression)) return value;
    const actual = argument(input, call);
    if (!actual || !access) return actual;
    if (!changed(access.receiver, access.key)) return member(actual, access.key);
  }

  function field(object: Expression, key: string, call?: CallExpression): Expression | undefined {
    const property = propertyOf(object, key);
    if (!property) return;
    if (isSpreadAssignment(property)) {
      const source = call ? suppliedValue(property.expression, call) : property.expression;
      return source && member(source, key);
    }
    const value = isShorthandPropertyAssignment(property) && isIdentifier(property.name) ? property.name
      : isPropertyAssignment(property) ? property.initializer : undefined;
    return value && call ? suppliedValue(value, call) : value;
  }

  const active = new Set<Expression>();
  function member(receiver: Expression, key: string, tuple = false): Expression | undefined {
    const object = origin(receiver);
    if (active.has(object) || changed(receiver, key)) return;
    if (isArrayLiteralExpression(object)) {
      const position = Number(key);
      if (!Number.isInteger(position) || position < 0 || String(position) !== key) return;
      const element = object.elements[position];
      if (!element || isOmittedExpression(element) || object.elements.slice(0, position + 1).some(isSpreadElement)) return;
      const type = checker.getTypeAtLocation(outerExpression(object));
      if (!isTupleType(type) || !type.getTarget().readonly) return;
      return element;
    }
    if (tuple) return;
    active.add(object);
    try {
      const source = copySource(receiver);
      if (isObjectLiteralExpression(object)) return field(object, key, isCallExpression(source) ? source : undefined);
      // Different return objects may still preserve the very same field.
      const parts = alternatives(object);
      if (!parts?.length) return;
      const inputs: Expression[] = [];
      for (const part of parts) {
        const source = origin(part);
        const value = isObjectLiteralExpression(source)
          ? field(source, key, isCallExpression(object) ? object : undefined)
          : member(part, key);
        if (!value) return;
        inputs.push(value);
      }
      return common(inputs);
    } finally {
      active.delete(object);
    }
  }

  // A constructor (including an inherited one) can replace the instance.
  function constructsInstance(owner: Node, seen = new Set<Node>()): boolean {
    if (!isClassDeclaration(owner) || seen.has(owner)) return false;
    seen.add(owner);
    for (const member of owner.members) {
      if (isConstructorDeclaration(member) && returnedValues(member, checker, true)
        .some(value => unwrapExpression(value).kind !== SyntaxKind.ThisKeyword)) return false;
    }
    const base = owner.heritageClauses?.find(h => h.token === SyntaxKind.ExtendsKeyword)?.types[0];
    if (!base) return true;
    if (!isExpressionWithTypeArguments(base)) return false;
    const parent = valueSymbol(copySource(base.expression))?.valueDeclaration?.resolve();
    return !!parent && !!index.resolveNode(parent) && constructsInstance(parent, seen);
  }

  function receiverClass(receiver: Expression, isStatic = false) {
    const constructor = isStatic ? receiver : isNewExpression(receiver) ? receiver.expression : undefined;
    if (!constructor) return;
    const owner = valueSymbol(copySource(constructor))?.valueDeclaration?.resolve();
    if (owner && index.resolveNode(owner) && (isStatic || constructsInstance(owner))) return owner;
  }

  function bodyOf(expression: Expression) {
    const callee = origin(expression);
    let fn;
    if (isArrowFunction(callee) || isFunctionExpression(callee)) fn = callee;
    else {
      const access = staticMemberAccess(callee);
      if (access && typeOnlyReceiver(callee)) return;
      const receiver = access && origin(access.receiver);
      const property = access && receiver && propertyOf(receiver, access.key);
      if (property && isMethodDeclaration(property)) fn = property;
      else if (access && receiver && isNewExpression(receiver)) {
        const owner = receiverClass(receiver);
        const method = valueSymbol(callee)?.valueDeclaration?.resolve();
        if (!owner || !method || !isMethodDeclaration(method) || method.parent !== owner || changed(access.receiver, access.key, method)) return;
        fn = method;
      } else {
        const symbol = access ? importedMember(access, checker, index) : valueSymbol(callee);
        const handle = symbol?.valueDeclaration;
        if (!handle || !isFunctionDeclaration.Handle(handle) || !index.resolveDeclaration(handle)) return;
        fn = functionBody(symbol);
      }
    }
    if (fn?.body) return fn;
  }

  function implementation(expression: Expression, awaited = false) {
    const fn = bodyOf(expression);
    if (!fn || fn.asteriskToken || (!awaited && asynchronous(fn))) return;
    return fn;
  }

  function nativeResult(call: CallExpression) {
    const fn = bodyOf(call.expression);
    return fn && (fn.asteriskToken || asynchronous(fn));
  }

  function result(call: CallExpression, awaited = false) {
    const fn = implementation(call.expression, awaited);
    if (!fn) return;
    const returned = common(returnedValues(fn, checker));
    if (!returned) return;
    const value = unwrapExpression(returned);
    if (!isCallExpression(value)) return suppliedValue(value, call);
    const actual = suppliedValue(value.expression, call);
    if (!actual) return;
    if (actual === value.expression) {
      const forwarded = origin(value);
      return isIdentifier(forwarded) ? suppliedValue(forwarded, call) : value;
    }
    const callback = implementation(actual);
    return callback && singleReturn(callback, checker);
  }

  function awaited(value: AwaitExpression) {
    const input = copySource(value.expression);
    if (!isCallExpression(input)) return;
    const output = result(input, true);
    if (!output) return;
    // Promise assimilation can replace a thenable with a different value.
    const type = checker.getTypeAtLocation(output);
    if (checker.getAwaitedType(type)?.id === type.id) return output;
  }

  function slots(value: Expression) {
    if (!isElementAccessExpression(value) || typeOnlyReceiver(value.expression)) return;
    const type = checker.getTypeAtLocation(unwrapExpression(value.argumentExpression));
    if (!type.isUnionType()) return;
    const keys = [...literalKeys(type)];
    if (keys.length !== type.getTypes().length) return;
    const inputs = keys.map(key => member(value.expression, String(key)));
    if (inputs.every(v => v !== undefined)) return inputs;
  }

  function alternative(value: Expression) {
    if (isElementAccessExpression(value)) return common(slots(value));
    if (!isConditionalExpression(value)) return;
    if (isAbsent(value.whenFalse, checker)) return value.whenTrue;
    if (isAbsent(value.whenTrue, checker)) return value.whenFalse;
    return common([value.whenTrue, value.whenFalse]);
  }

  function next(value: Expression) {
    if (isCallExpression(value)) return result(value);
    if (isAwaitExpression(value)) return awaited(value);
    if (isConditionalExpression(value) || isElementAccessExpression(value) && !staticMemberAccess(value)) return alternative(value);
    const access = staticMemberAccess(value);
    if (access) return member(access.receiver, access.key);
    if (!isIdentifier(value)) return;
    const binding = valueSymbol(value);
    if (binding?.declarations.length !== 1) return;
    const node = binding.valueDeclaration?.resolve();
    if (!node) return;
    if (isVariableDeclaration(node)) return references.initializer(node);
    if (isParameterDeclaration(node)) return argument(node);
    const copy = constantMember(node, argument, member);
    if (copy) return member(copy.receiver, copy.key);
    return defaultCallable(node);
  }

  function origin(expression: Expression): Expression {
    let value = unwrapExpression(expression);
    const path: Expression[] = [];
    while (!cache.has(value)) {
      // Install a stop before visiting the receiver or factory. References can be recursive.
      cache.set(value, value);
      path.push(value);
      const step = next(value);
      if (!step) break;
      value = unwrapExpression(step);
    }
    const root = cache.get(value)!;
    for (const node of path) cache.set(node, root);
    return root;
  }
  // Different values can still come from the same library. Expose all branches
  // so receiver classification can require agreement without picking one binding.
  function alternatives(value: Expression) {
    if (isElementAccessExpression(value)) return slots(value);
    const branches = branchValues(value);
    if (branches) return branches;
    if (isIdentifier(value)) {
      const handle = valueSymbol(value)?.valueDeclaration;
      const parameter = handle && isParameterDeclaration.Handle(handle) && handle.resolve();
      if (parameter) return supplied(parameter);
    }
    if (isCallExpression(value)) {
      const fn = implementation(value.expression);
      if (fn) return returnedValues(fn, checker);
    }
  }

  // The compiler can collapse structurally compatible object literals to the
  // first object's type. Reject distinct value sources even when that happens.
  function conflicts(receiver: Expression, key: string, member: Node) {
    if (changed(receiver, key)) return true;
    const object = origin(receiver);
    const parts = alternatives(object);
    // Both typeof and ReturnType can describe unrelated objects. Every
    // source must lead to the literal, its actual binding or its own this.
    return (parts?.length ? parts : [object]).some(part => {
      const source = origin(part);
      if (isObjectLiteralExpression(source)) return propertyOf(source, key) !== member;
      if (source.kind === SyntaxKind.ThisKeyword) return thisOwner(source)?.parent !== member.parent;
      const owner = member.parent && outerExpression(member.parent).parent;
      if (!owner || !isVariableDeclaration(owner)) return true;
      const access = staticMemberAccess(source);
      const binding = access ? importedMember(access, checker, index) : valueSymbol(source);
      return binding?.valueDeclaration?.resolve() !== owner;
    });
  }

  const returnsOf = (owner: Node) => returnedValues(owner, checker, true);
  return {
    ...references, sources: supplied.sources, returnsOf, implementation, receiverClass, globalChanged, changed,
    origin, member, conflicts, result, awaited, nativeResult, alternative, alternatives, argument,
  };
}

const views = new WeakMap<TypeScriptDeclarationIndex, ReturnType<typeof createCallValues>>();

export function callValues(checker: Checker, index: TypeScriptDeclarationIndex) {
  let values = views.get(index);
  if (!values) {
    values = createCallValues(checker, index);
    views.set(index, values);
  }
  return values;
}
