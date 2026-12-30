import { SyntaxKind, type Expression, type Node, type ObjectBindingPattern, type ShorthandPropertyAssignment } from "typescript/ast";
import {
  isAccessExpression, isAccessorDeclaration, isArrayLiteralExpression, isBinaryExpression, isBindingElement,
  isComputedPropertyName,
  isEnumMember, isExportAssignment, isExpressionWithTypeArguments, isHeritageClause, isIdentifier, isMethodDeclaration,
  isObjectBindingPattern, isObjectLiteralExpression, isParameterDeclaration, isPropertyAssignment, isPropertyDeclaration,
  isShorthandPropertyAssignment, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { FileNode } from "../../../graph/source-identity.ts";
import { hasOriginalSyntax } from "../../source-mapping/source-locations.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import type { SourceDeclarations, TopLevelSymbol } from "../../symbols/typescript-declaration-index.ts";
import { bindingElementOwners } from "../../syntax/typescript-binding-patterns.ts";
import { destructuredPropertyName, readAssignmentProperties } from "../../syntax/typescript-destructuring.ts";

type ValueOwners = readonly (TopLevelSymbol | FileNode)[];

export type ValueReference = { name: Node; expression: Node; owners: ValueOwners } & (
  | { kind: "name" }
  | ({ kind: "member" } & NonNullable<ReturnType<typeof staticMemberAccess>>)
  | { kind: "shorthand"; expression: ShorthandPropertyAssignment }
  | { kind: "destructured"; pattern: ObjectBindingPattern; key: string }
  | { kind: "assignment-property"; source: Expression; path: readonly (string | number)[]; key: string }
);

function isValueMember(node: Node) {
  return isMethodDeclaration(node) || isAccessorDeclaration(node) || isPropertyDeclaration(node) || isParameterDeclaration(node)
    || isPropertyAssignment(node) || isShorthandPropertyAssignment(node) || isEnumMember(node);
}

export function collectValueReferences(
  { source, statements, mapping, declarations }: SourceDeclarations,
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
  for (const statement of statements) {
    const executable = statement.kind === SyntaxKind.Block
      || (statement.kind > SyntaxKind.VariableStatement && statement.kind <= SyntaxKind.LastStatement);
    if (!executable && !isExportAssignment(statement)) continue;
    // A generated wrapper may contain the document's top-level executable statements.
    // A copied identifier inside a generated statement is insufficient evidence.
    if (mapping && statement.parent !== source && !hasOriginalSyntax(mapping, statement)) continue;
    scopes.push([statement, [ownerFile]]);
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
          for (const property of readAssignmentProperties(target)) {
            references.push({ kind: "assignment-property", ...property, owners, source: node.right });
          }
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
