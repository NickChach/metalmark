import { SyntaxKind, type Expression, type Node, type SourceFile } from "typescript/ast";
import {
  isArrowFunction, isObjectLiteralExpression, isReturnStatement, isAsExpression, isBigIntLiteral, isCallExpression, isComputedPropertyName, isElementAccessExpression, isExpressionWithTypeArguments,
  isIdentifier, isNonNullExpression, isNumericLiteral,
  isParenthesizedExpression, isPrefixUnaryExpression, isPrivateIdentifier, isPropertyAccessExpression, isSatisfiesExpression,
  isNewExpression, isStringLiteralLikeNode, isTaggedTemplateExpression, isTypeAssertion,
} from "typescript/ast/is";

export function sourceLocation(source: SourceFile, node: Node): { line: number; column: number } {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { line: line + 1, column: character + 1 };
}

export function isExpressionWrapper(node: Node) {
  return isParenthesizedExpression(node) || isNonNullExpression(node) || isAsExpression(node)
    || isSatisfiesExpression(node) || isTypeAssertion(node) || isExpressionWithTypeArguments(node);
}

export function unwrapExpression(expression: Expression): Expression {
  while (isExpressionWrapper(expression)) {
    expression = expression.expression;
  }
  return expression;
}

export function outerExpression(node: Node): Node {
  while (node.parent && isExpressionWrapper(node.parent) && node.parent.expression === node) {
    node = node.parent;
  }
  return node;
}

export function directInvocation(node: Expression) {
  const expression = outerExpression(node);
  const parent = expression.parent;
  if (!parent) return;
  if ((isCallExpression(parent) || isNewExpression(parent)) && parent.expression === expression) return parent;
  if (isTaggedTemplateExpression(parent) && parent.tag === expression) return parent;
}

function isLiteralPropertyName(node: Node) {
  return isStringLiteralLikeNode(node) || isNumericLiteral(node);
}

function literalPropertyKey(expression: Expression) {
  const name = unwrapExpression(expression);
  if (isLiteralPropertyName(name)) return { name, key: name.text };
  if (isPrefixUnaryExpression(name) && (name.operator === SyntaxKind.PlusToken || name.operator === SyntaxKind.MinusToken)) {
    const operand = unwrapExpression(name.operand);
    if (!isNumericLiteral(operand)) return;
    const value = Number(operand.text);
    return { name, key: String(name.operator === SyntaxKind.MinusToken ? -value : value) };
  }
}

export function staticPropertyName(property: Node | undefined) {
  if (!property) return;
  if (isComputedPropertyName(property)) return literalPropertyKey(property.expression);
  if (isIdentifier(property) || isPrivateIdentifier(property) || isBigIntLiteral(property) || isLiteralPropertyName(property)) {
    return { name: property, key: property.text };
  }
}

export function staticMemberAccess(expression: Expression) {
  if (isPropertyAccessExpression(expression) && (isIdentifier(expression.name) || isPrivateIdentifier(expression.name))) {
    return { receiver: expression.expression, name: expression.name, key: expression.name.text };
  }
  if (!isElementAccessExpression(expression)) return;

  const member = literalPropertyKey(expression.argumentExpression);
  if (member) return { receiver: expression.expression, ...member };
}

/** Walk in source order. A visitor can return the children to visit, including an empty list. */
export function walkTypeScriptNodes(roots: readonly Node[], visit: (node: Node) => readonly Node[] | void): void {
  const pending = [...roots].reverse();
  const children: Node[] = [];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const selected = visit(node);
    if (selected === undefined) {
      children.length = 0;
      node.forEachChild(child => { children.push(child); });
    }
    const next = selected ?? children;
    for (let index = next.length - 1; index >= 0; index--) {
      pending.push(next[index]);
    }
  }
}

export function isReturnedObjectMember(member: Node): boolean {
  const object = member.parent;
  return !!object && isObjectLiteralExpression(object) && isDirectlyReturned(object);
}

export function isDirectlyReturned(node: Node): boolean {
  const expression = outerExpression(node);
  const parent = expression.parent;
  return !!parent && (
    (isReturnStatement(parent) && parent.expression === expression)
    || (isArrowFunction(parent) && parent.body === expression)
  );
}
