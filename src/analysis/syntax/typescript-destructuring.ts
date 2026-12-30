import { SyntaxKind, type Expression, type Node } from "typescript/ast";
import {
  isArrayLiteralExpression, isBigIntLiteral, isBinaryExpression, isObjectLiteralExpression, isPrivateIdentifier,
  isPropertyAssignment, isShorthandPropertyAssignment, isSpreadElement,
} from "typescript/ast/is";
import { type Checker, IndexKind, type Type } from "typescript/sync";
import { staticPropertyName, unwrapExpression } from "./typescript-ast.ts";

export function destructuredPropertyName(property: Node | undefined) {
  const member = staticPropertyName(property);
  if (member && !isPrivateIdentifier(member.name) && !isBigIntLiteral(member.name)) return member;
}

export function* readAssignmentProperties(target: Expression) {
  const pending: { target: Expression; path: readonly (string | number)[] }[] = [{ target, path: [] }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const pattern = unwrapExpression(entry.target);
    const { path } = entry;
    if (isObjectLiteralExpression(pattern)) {
      for (const property of pattern.properties) {
        if (!isShorthandPropertyAssignment(property) && !isPropertyAssignment(property)) continue;
        const member = destructuredPropertyName(property.name);
        if (!member) continue;
        yield { ...member, expression: property, path };
        if (isPropertyAssignment(property)) pending.push({ target: property.initializer, path: [...path, member.key] });
      }
    } else if (isArrayLiteralExpression(pattern)) {
      for (const [index, element] of pattern.elements.entries()) {
        if (isSpreadElement(element)) break;
        pending.push({ target: element, path: [...path, index] });
      }
    } else if (isBinaryExpression(pattern) && pattern.operatorToken.kind === SyntaxKind.EqualsToken) {
      pending.push({ target: pattern.left, path });
    }
  }
}

export function assignmentPropertyBinding(
  checker: Checker, source: Expression, path: readonly (string | number)[], key: string,
) {
  let type: Type | undefined = checker.getTypeAtLocation(source);
  for (const segment of path) {
    const receiver = checker.getNonNullableType(type);
    type = checker.getTypeOfPropertyOfType(receiver, String(segment));
    if (!type && typeof segment === "number") type = checker.getIndexTypeOfType(receiver, IndexKind.Number);
    if (!type) return;
  }
  return checker.getPropertyOfType(checker.getNonNullableType(type), key);
}
