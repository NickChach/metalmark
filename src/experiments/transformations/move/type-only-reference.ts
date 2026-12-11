import { SyntaxKind, type Node } from "typescript/ast";
import {
  isClassDeclaration, isClassExpression, isExportDeclaration, isExportSpecifier, isExpressionWithTypeArguments,
  isHeritageClause, isTypeNode,
} from "typescript/ast/is";

export function isTypeOnlyReference(node: Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isExpressionWithTypeArguments(parent)) {
      const clause = parent.parent;
      if (!clause || !isHeritageClause(clause)) continue;
      return clause.token === SyntaxKind.ImplementsKeyword || !clause.parent
        || (!isClassDeclaration(clause.parent) && !isClassExpression(clause.parent));
    }
    if (isTypeNode(parent)) return true;
    if (isExportSpecifier(parent)) {
      const declaration = parent.parent?.parent;
      return parent.isTypeOnly || !!declaration && isExportDeclaration(declaration) && declaration.isTypeOnly;
    }
  }
  return false;
}
