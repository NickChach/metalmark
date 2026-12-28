import { semanticProperty } from "../../syntax/typescript-member-keys.ts";
import { NodeFlags, SyntaxKind, type Expression, type Identifier, type Node, type ParameterDeclaration,
  type VariableDeclaration } from "typescript/ast";
import {
  isArrayBindingPattern, isArrowFunction, isBinaryExpression, isBindingElement, isBlock, isConditionalExpression,
  isExportAssignment, isFunctionDeclaration, isFunctionExpression, isIdentifier, isParameterDeclaration, isShorthandPropertyAssignment,
  isTypeQueryNode, isVariableDeclaration, isVariableStatement,
} from "typescript/ast/is";
import { SymbolFlags, type Checker, type Symbol, type Type } from "typescript/sync";
import { staticMemberAccess, staticPropertyName, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { findLiteralMemberBinding, resolveAlias } from "../../syntax/typescript-bindings.ts";
import { accessKinds } from "../values/typescript-value-access.ts";

/** Overload signatures can be the value declaration. Require one implementing body in the same file. */
export function functionBody(binding: Symbol) {
  let implementation;
  for (const handle of binding.declarations) {
    if (handle.path !== binding.valueDeclaration?.path || !isFunctionDeclaration.Handle(handle)) return;
    const fn = handle.resolve();
    if (!fn) return;
    if (fn.body) {
      if (implementation) return;
      implementation = fn;
    }
  }
  return implementation;
}

export function branchValues(value: Node) {
  if (isConditionalExpression(value)) return [value.whenTrue, value.whenFalse];
  if (isBinaryExpression(value) && (value.operatorToken.kind === SyntaxKind.QuestionQuestionToken
    || value.operatorToken.kind === SyntaxKind.BarBarToken)) return [value.left, value.right];
}

export function bindingAccess(name: Identifier) {
  return accessKinds(name.parent && isShorthandPropertyAssignment(name.parent) ? name.parent : name);
}

// A local can be populated after its declaration, for example inside a try
// block. Require one direct assignment and no earlier read or competing write.
function bindingUse(name: Identifier, checker: Checker) {
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol || symbol.declarations.length !== 1 && (!isFunctionDeclaration(name.parent)
    || functionBody(symbol) !== name.parent)) return;
  let firstRead = Infinity;
  let assignment: Expression | undefined;
  for (const handle of checker.getReferencesToSymbolInFile(name.getSourceFile().fileName, symbol)) {
    const node = handle.resolve();
    if (!node?.parent) return;
    if (node === name || isTypeQueryNode(node.parent)) continue;
    if (!isIdentifier(node)) return;
    if (!bindingAccess(node).includes("WRITES")) {
      firstRead = Math.min(firstRead, node.pos);
      continue;
    }
    const parent = node.parent;
    if (assignment || !isBinaryExpression(parent) || parent.left !== node
      || (parent.operatorToken.kind !== SyntaxKind.EqualsToken
        && parent.operatorToken.kind !== SyntaxKind.QuestionQuestionEqualsToken)) return;
    assignment = parent.right;
  }
  if (assignment && assignment.end > firstRead) return;
  return { assignment, used: firstRead < Infinity };
}

export function unchangedBinding(name: Identifier, checker: Checker, requireUse = false) {
  const use = bindingUse(name, checker);
  return !!use && !use.assignment && (!requireUse || use.used);
}

export function singleLocalAssignment(node: VariableDeclaration, checker: Checker) {
  const statement = node.parent.parent;
  if (!(node.parent.flags & NodeFlags.Let) || !isIdentifier(node.name)
    || !isVariableStatement(statement) || !isBlock(statement.parent)) return;
  const use = bindingUse(node.name, checker);
  if (use && !(node.initializer && use.assignment)) return node.initializer ?? use.assignment;
}

// Checker lookups cross the native compiler boundary. Share results only
// within this project's declaration index, including negative lookups.
function callSymbols(checker: Checker) {
  const bindings = new Map<Node, Symbol | undefined>();
  const aliases = new Map<Symbol, Symbol | undefined>();
  const receivers = new Map<Node, Type>();
  const properties = new Map<Type, Map<string, Symbol | undefined>>();

  function preload(nodes: Node[]) {
    if (!nodes.length) return;
    const symbols = checker.getSymbolAtLocation(nodes);
    nodes.forEach((node, i) => bindings.set(node, symbols[i]));
  }

  function raw(node: Node) {
    if (!bindings.has(node)) bindings.set(node, checker.getSymbolAtLocation(node));
    return bindings.get(node);
  }

  function identifier(node: Identifier) {
    if (!node.parent || !isShorthandPropertyAssignment(node.parent)) return raw(node);
    if (!bindings.has(node.parent)) bindings.set(node.parent, checker.getShorthandAssignmentValueSymbol(node.parent));
    return bindings.get(node.parent);
  }

  function resolve(symbol: Symbol | undefined) {
    if (!symbol || !(symbol.flags & SymbolFlags.Alias)) return symbol;
    if (!aliases.has(symbol)) {
      const runtime = checker.getSymbolFlags(symbol, true) & SymbolFlags.Value;
      aliases.set(symbol, runtime ? resolveAlias(checker, symbol) : undefined);
    }
    return aliases.get(symbol);
  }

  function typeOnly(node: Node) {
    const symbol = raw(node);
    return !!symbol && !resolve(symbol);
  }

  function valueSymbol(expression: Expression) {
    const value = unwrapExpression(expression);
    if (isIdentifier(value)) return resolve(identifier(value));
    const member = staticMemberAccess(value);
    if (member) return resolve(raw(member.name) ?? findLiteralMemberBinding(checker, member));
  }

  function receiverType(node: Node) {
    let type = receivers.get(node);
    if (!type) {
      type = checker.getNonNullableType(checker.getTypeAtLocation(node));
      receivers.set(node, type);
    }
    return type;
  }

  function property(type: Type, key: string) {
    let members = properties.get(type);
    if (!members) properties.set(type, members = new Map());
    if (!members.has(key)) members.set(key, semanticProperty(checker, type, key));
    return members.get(key);
  }

  return { preload, raw, identifier, typeOnly, valueSymbol, receiverType, property };
}

export function defaultCallable(node: Node) {
  if (!isExportAssignment(node) || node.isExportEquals) return;
  const expression = unwrapExpression(node.expression);
  if (isArrowFunction(expression) || isFunctionExpression(expression)) return expression;
}

export function constantMember(node: Node, argument?: (parameter: ParameterDeclaration) => Expression | undefined,
  read?: (receiver: Expression, key: string, tuple?: boolean) => Expression | undefined): { receiver: Expression; key: string } | undefined {
  if (!isBindingElement(node) || node.initializer || node.dotDotDotToken) return;
  const declaration = node.parent.parent;
  const tuple = isArrayBindingPattern(node.parent);
  const key = tuple ? String(node.parent.elements.indexOf(node)) : staticPropertyName(node.propertyName ?? node.name)?.key;
  if (key === undefined) return;
  let receiver;
  if (isVariableDeclaration(declaration) && (declaration.parent.flags & NodeFlags.Const)) {
    receiver = declaration.initializer;
  } else if (isParameterDeclaration(declaration)) {
    receiver = argument?.(declaration);
  } else if (read && isBindingElement(declaration)) {
    const outer = constantMember(declaration, argument, read);
    if (outer) receiver = read(outer.receiver, outer.key);
  }
  // An arbitrary iterable need not yield its numeric properties.
  if (receiver && (!tuple || read?.(receiver, key, true))) return { receiver, key };
}

export function callReferences(checker: Checker) {
  const symbols = callSymbols(checker);
  const copies = new Map<Expression, Expression>();
  const assignments = new Map<VariableDeclaration, Expression | undefined>();

  function initializer(node: VariableDeclaration) {
    if (node.parent.flags & (NodeFlags.Const | NodeFlags.Using)) return node.initializer;
    if (!assignments.has(node)) assignments.set(node, singleLocalAssignment(node, checker));
    return assignments.get(node);
  }

  // Follow stable copies without evaluating factory bodies or reading members.
  // This is also safe to use while building the write inventory itself.
  function copySource(expression: Expression) {
    let value = unwrapExpression(expression);
    const path: Expression[] = [];
    while (isIdentifier(value) && !copies.has(value)) {
      copies.set(value, value);
      path.push(value);
      const handle = symbols.identifier(value)?.valueDeclaration;
      const node = handle && isVariableDeclaration.Handle(handle) && handle.resolve();
      const source = node && initializer(node);
      if (!source) break;
      value = unwrapExpression(source);
    }
    const source = copies.get(value) ?? value;
    for (const node of path) copies.set(node, source);
    return source;
  }

  function typeOnlyReceiver(expression: Expression) {
    let value = copySource(expression);
    const seen = new Set<Node>();
    while (!seen.has(value)) {
      seen.add(value);
      if (isIdentifier(value)) return symbols.typeOnly(value);
      const access = staticMemberAccess(value);
      if (!access) return false;
      if (symbols.typeOnly(access.name)) return true;
      value = copySource(access.receiver);
    }
    return false;
  }

  const { preload, raw, typeOnly, valueSymbol, receiverType, property } = symbols;
  return { preload, raw, typeOnly, valueSymbol, receiverType, property, initializer, copySource, typeOnlyReceiver };
}
