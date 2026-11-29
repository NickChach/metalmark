import type { Expression, Node, SourceFile } from "typescript/ast";
import {
  isAsExpression, isElementAccessExpression, isExpressionWithTypeArguments, isIdentifier, isNonNullExpression, isNumericLiteral,
  isParenthesizedExpression, isPrivateIdentifier, isPropertyAccessExpression, isSatisfiesExpression, isStringLiteralLikeNode,
  isTypeAssertion,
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

export function staticMemberAccess(expression: Expression) {
  if (isPropertyAccessExpression(expression) && (isIdentifier(expression.name) || isPrivateIdentifier(expression.name))) {
    return { receiver: expression.expression, name: expression.name };
  }
  if (isElementAccessExpression(expression)
    && (isStringLiteralLikeNode(expression.argumentExpression) || isNumericLiteral(expression.argumentExpression))) {
    return { receiver: expression.expression, name: expression.argumentExpression };
  }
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
