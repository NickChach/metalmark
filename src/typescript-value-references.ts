import { SyntaxKind, type Expression, type Node, type ObjectBindingPattern, type ShorthandPropertyAssignment } from "typescript/ast";
import {
  isAccessExpression, isArrayLiteralExpression, isBinaryExpression, isBindingElement, isComputedPropertyName,
  isExportAssignment, isExpressionWithTypeArguments, isHeritageClause, isIdentifier, isMethodDeclaration,
  isNumericLiteral, isObjectBindingPattern, isObjectLiteralExpression, isPropertyAssignment, isPropertyDeclaration,
  isShorthandPropertyAssignment, isSpreadElement, isStringLiteralLikeNode, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { FileNode } from "./source-identity.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
import type { SourceDeclarations, TopLevelSymbol } from "./typescript-declaration-index.ts";
import { bindingIdentifiers } from "./typescript-declarations.ts";

type ValueOwners = readonly (TopLevelSymbol | FileNode)[];

export type ValueReference = { name: Node; expression: Node; owners: ValueOwners } & (
  | { kind: "name" }
  | { kind: "member"; receiver: Expression }
  | { kind: "shorthand"; expression: ShorthandPropertyAssignment }
  | { kind: "destructured"; pattern: ObjectBindingPattern; key: string }
  | { kind: "assignment-property"; source: Expression; path: readonly (string | number)[]; key: string }
);

function staticPropertyName(property: Node | undefined) {
  if (!property) return;
  const computed = isComputedPropertyName(property);
  const name = computed ? property.expression : property;
  if ((!computed && isIdentifier(name)) || isStringLiteralLikeNode(name) || isNumericLiteral(name)) return name;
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
        const name = staticPropertyName(property.name);
        if (!name) continue;
        references.push({ kind: "assignment-property", name, expression: property, owners, source, path, key: name.text });
        if (isPropertyAssignment(property)) pending.push({ target: property.initializer, path: [...path, name.text] });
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

function isWithinBindingPattern(pattern: Node, root: Node): boolean {
  for (let current = pattern; ; ) {
    if (current === root) return true;
    const binding = current.parent;
    if (!binding || !isBindingElement(binding) || binding.name !== current || !binding.parent) return false;
    current = binding.parent;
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
    } else if ((kind === "method" || isPropertyDeclaration(root)) && root.parent) {
      // Attribute class member accesses to the member and the class.
      scopes.push([root, [...owners, ...(declarations.get(root.parent) ?? [])]]);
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
      if (node !== root && (isMethodDeclaration(node) || isPropertyDeclaration(node)) && declarations.has(node)) return [];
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
        const name = pattern && !node.dotDotDotToken ? staticPropertyName(node.propertyName ?? node.name) : undefined;
        let bindingOwners = owners;
        if ((name || node.initializer) && sharedBinding && node.name && isWithinBindingPattern(node.parent, sharedBinding)) {
          const names = new Set(Array.from(bindingIdentifiers(node.name), identifier => identifier.text));
          bindingOwners = owners.filter(owner => names.has(owner.name));
        }
        if (name && pattern) {
          references.push({
            kind: "destructured", name, expression: node, owners: bindingOwners, pattern, key: name.text,
          });
        }
        if (node.initializer && bindingOwners !== owners) {
          // A binding default supplies only the names introduced by this element.
          scopes.push([node.initializer, bindingOwners]);
          const children: Node[] = [];
          node.forEachChild(child => {
            if (child !== node.initializer) children.push(child);
          });
          return children;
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
