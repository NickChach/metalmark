import { SyntaxKind, type Expression, type Node, type ObjectBindingPattern, type ShorthandPropertyAssignment } from "typescript/ast";
import {
  isAccessExpression, isAccessorDeclaration, isArrayLiteralExpression, isBigIntLiteral, isBinaryExpression, isBindingElement,
  isComputedPropertyName,
  isEnumMember, isExportAssignment, isExpressionWithTypeArguments, isHeritageClause, isIdentifier, isMethodDeclaration,
  isObjectBindingPattern, isObjectLiteralExpression, isParameterDeclaration, isPrivateIdentifier, isPropertyAssignment, isPropertyDeclaration,
  isShorthandPropertyAssignment, isSpreadElement, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { FileNode } from "../../../graph/source-identity.ts";
import { staticMemberAccess, staticPropertyName, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import type { SourceDeclarations, TopLevelSymbol } from "../../symbols/typescript-declaration-index.ts";
import { bindingElementOwners } from "../../syntax/typescript-binding-patterns.ts";

type ValueOwners = readonly (TopLevelSymbol | FileNode)[];

export type ValueReference = { name: Node; expression: Node; owners: ValueOwners } & (
  | { kind: "name" }
  | ({ kind: "member" } & NonNullable<ReturnType<typeof staticMemberAccess>>)
  | { kind: "shorthand"; expression: ShorthandPropertyAssignment }
  | { kind: "destructured"; pattern: ObjectBindingPattern; key: string }
  | { kind: "assignment-property"; source: Expression; path: readonly (string | number)[]; key: string }
);

function destructuredPropertyName(property: Node | undefined) {
  const member = staticPropertyName(property);
  if (member && !isPrivateIdentifier(member.name) && !isBigIntLiteral(member.name)) return member;
}

function isValueMember(node: Node) {
  return isMethodDeclaration(node) || isAccessorDeclaration(node) || isPropertyDeclaration(node) || isParameterDeclaration(node)
    || isPropertyAssignment(node) || isShorthandPropertyAssignment(node) || isEnumMember(node);
}

function collectAssignmentReads(
  target: Expression,
  source: Expression,
  owners: ValueOwners,
  references: ValueReference[],
): void {
  const pending: { target: Expression; path: readonly (string | number)[] }[] = [{ target, path: [] }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const pattern = unwrapExpression(entry.target);
    const { path } = entry;
    if (isObjectLiteralExpression(pattern)) {
      for (const property of pattern.properties) {
        if (!isShorthandPropertyAssignment(property) && !isPropertyAssignment(property)) continue;
        const member = destructuredPropertyName(property.name);
        if (!member) continue;
        references.push({ kind: "assignment-property", ...member, expression: property, owners, source, path });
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

export function collectValueReferences(
  { source, declarations }: SourceDeclarations,
  ownerFile: FileNode,
): ValueReference[] {
  const scopes: [Node, ValueOwners][] = [];
  for (const [root, owners] of declarations) {
    const { kind } = owners[0];
    if (kind === "function" || kind === "variable" || kind === "class" || kind === "enum") {
      scopes.push([root, owners]);
    } else if (isValueMember(root)) {
      for (let parent = root.parent; parent; parent = parent.parent) {
        const enclosing = declarations.get(parent);
        if (!enclosing) continue;
        scopes.push([root, [...owners, ...enclosing]]);
        break;
      }
    }
  }
  for (const statement of source.statements) {
    const executable = statement.kind === SyntaxKind.Block
      || (statement.kind > SyntaxKind.VariableStatement && statement.kind <= SyntaxKind.LastStatement);
    if (executable || isExportAssignment(statement)) scopes.push([statement, [ownerFile]]);
  }
  const references: ValueReference[] = [];
  for (const [root, owners] of scopes) {
    const sharedBinding = owners.length > 1 && isVariableDeclaration(root) ? root.name : undefined;
    walkTypeScriptNodes([root], node => {
      if (node !== root && isValueMember(node) && declarations.has(node)) return [];
      if (isExpressionWithTypeArguments(node)) return [node.expression];
      if (isTypeNode(node) || (isHeritageClause(node) && node.token === SyntaxKind.ImplementsKeyword)) return [];
      if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.EqualsToken) {
        const target = unwrapExpression(node.left);
        if (isObjectLiteralExpression(target) || isArrayLiteralExpression(target)) {
          collectAssignmentReads(target, node.right, owners, references);
        }
      }
      if (isBindingElement(node) && node.parent) {
        const pattern = isObjectBindingPattern(node.parent) ? node.parent : undefined;
        const member = pattern && !node.dotDotDotToken ? destructuredPropertyName(node.propertyName ?? node.name) : undefined;
        const propertyName = node.propertyName;
        const computedName = propertyName && isComputedPropertyName(propertyName) ? propertyName : undefined;
        const bindingOwners = (member || node.initializer || computedName) && sharedBinding
          ? bindingElementOwners(node, sharedBinding, owners) ?? owners
          : owners;
        if (member && pattern) {
          references.push({
            kind: "destructured", ...member, expression: node, owners: bindingOwners, pattern,
          });
        }
        if (bindingOwners !== owners && (node.initializer || computedName)) {
          // A key or default supplies only the names introduced by this element.
          if (computedName) scopes.push([computedName, bindingOwners]);
          if (node.initializer) scopes.push([node.initializer, bindingOwners]);
          return node.name ? [node.name] : [];
        }
      } else if (isAccessExpression(node)) {
        const access = staticMemberAccess(node);
        if (access) references.push({ kind: "member", ...access, expression: node, owners });
      } else if (isIdentifier(node) && node.parent) {
        const parent = node.parent;
        if (isShorthandPropertyAssignment(parent) && parent.name === node) {
          references.push({ kind: "shorthand", name: node, expression: parent, owners });
        } else if (!("name" in parent && parent.name === node)
          && !("propertyName" in parent && parent.propertyName === node)) {
          references.push({ kind: "name", name: node, expression: node, owners });
        }
      }
    });
  }
  return references;
}
