import { SyntaxKind, type Node } from "typescript/ast";
import {
  isAccessExpression, isArrayLiteralExpression, isArrowFunction, isAssignmentOperator, isBinaryExpression, isBindingElement,
  isCallExpression, isConditionalExpression, isDeleteExpression, isExportAssignment, isForInStatement, isForOfStatement,
  isJsxAttribute, isJsxExpression,
  isNewExpression, isObjectLiteralExpression, isParameterDeclaration, isPostfixUnaryExpression, isPrefixUnaryExpression,
  isPropertyAssignment, isPropertyDeclaration, isReturnStatement, isShorthandPropertyAssignment, isSpreadAssignment,
  isSpreadElement, isVariableDeclaration,
} from "typescript/ast/is";
import type { MappedSource } from "../../../project/content-mappers/source-mappings.ts";
import { hasOriginalSyntax } from "../../source-mapping/source-locations.ts";
import { isExpressionWrapper, outerExpression } from "../../syntax/typescript-ast.ts";

export type AccessKind = "READS" | "WRITES";

export function accessKinds(expression: Node, mapping?: MappedSource): readonly AccessKind[] {
  for (let child = expression; child.parent; child = child.parent) {
    const parent = child.parent;
    if (isBinaryExpression(parent) && parent.left === child && isAssignmentOperator(parent.operatorToken.kind)) {
      if (mapping && !hasOriginalSyntax(mapping, parent, parent.operatorToken.end)) return [];
      return parent.operatorToken.kind === SyntaxKind.EqualsToken ? ["WRITES"] : ["READS", "WRITES"];
    }
    if (isAccessExpression(expression) && isDeleteExpression(parent) && parent.expression === child) {
      return mapping && !hasOriginalSyntax(mapping, parent) ? [] : ["WRITES"];
    }
    if ((isForInStatement(parent) || isForOfStatement(parent)) && parent.initializer === child) {
      if (mapping && !hasOriginalSyntax(mapping, parent, parent.expression.pos)) return [];
      return ["WRITES"];
    }
    if ((isPrefixUnaryExpression(parent) || isPostfixUnaryExpression(parent))
      && (parent.operator === SyntaxKind.PlusPlusToken || parent.operator === SyntaxKind.MinusMinusToken)) {
      if (mapping && !hasOriginalSyntax(mapping, parent)) return [];
      return ["READS", "WRITES"];
    }

    // These nodes can enclose a target inside a destructuring assignment.
    if (isArrayLiteralExpression(parent) || isObjectLiteralExpression(parent)) continue;
    if (isPropertyAssignment(parent) && parent.initializer === child) continue;
    if ((isSpreadAssignment(parent) || isSpreadElement(parent) || isExpressionWrapper(parent))
      && parent.expression === child) {
      continue;
    }
    break;
  }
  return ["READS"];
}

export function isFunctionValue(expression: Node): boolean {
  const value = outerExpression(expression);
  const parent = value.parent;
  if (!parent) return false;
  if (isShorthandPropertyAssignment(value)) return accessKinds(value)[0] === "READS";
  if (isShorthandPropertyAssignment(parent)) return parent.objectAssignmentInitializer === value;
  if (isCallExpression(parent) || isNewExpression(parent)) return parent.expression !== value;
  if (isAccessExpression(parent)) return parent.expression === value;
  if (isJsxExpression(parent)) return !!parent.parent && isJsxAttribute(parent.parent);
  if (isVariableDeclaration(parent) || isParameterDeclaration(parent) || isBindingElement(parent)
    || isPropertyAssignment(parent) || isPropertyDeclaration(parent)) {
    return parent.initializer === value;
  }
  if (isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    return operator === SyntaxKind.QuestionQuestionToken || operator === SyntaxKind.BarBarToken
      || (parent.right === value && (operator === SyntaxKind.AmpersandAmpersandToken || isAssignmentOperator(operator)));
  }
  if (isConditionalExpression(parent)) return parent.whenTrue === value || parent.whenFalse === value;
  return isExportAssignment(parent) || isReturnStatement(parent) || isArrayLiteralExpression(parent)
    || (isArrowFunction(parent) && parent.body === value);
}
