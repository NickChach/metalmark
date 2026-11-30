import { SyntaxKind, type Expression, type Node, type ObjectBindingPattern, type ShorthandPropertyAssignment } from "typescript/ast";
import {
  isAccessExpression, isBindingElement, isComputedPropertyName, isExportAssignment, isExpressionWithTypeArguments,
  isHeritageClause, isIdentifier, isMethodDeclaration, isNumericLiteral, isObjectBindingPattern,
  isPropertyDeclaration, isShorthandPropertyAssignment, isStringLiteralLikeNode, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { FileNode } from "./source-identity.ts";
import { staticMemberAccess, walkTypeScriptNodes } from "./typescript-ast.ts";
import type { SourceDeclarations, TopLevelSymbol } from "./typescript-declaration-index.ts";
import { bindingIdentifiers } from "./typescript-declarations.ts";

type ValueOwners = readonly (TopLevelSymbol | FileNode)[];

export type ValueReference = { name: Node; expression: Node; owners: ValueOwners } & (
  | { kind: "name" }
  | { kind: "member"; receiver: Expression }
  | { kind: "shorthand"; expression: ShorthandPropertyAssignment }
  | { kind: "destructured"; pattern: ObjectBindingPattern; key: string }
);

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
      if (isBindingElement(node) && !node.dotDotDotToken && node.parent && isObjectBindingPattern(node.parent)) {
        const property = node.propertyName ?? node.name;
        const computed = property && isComputedPropertyName(property);
        const name = computed ? property.expression : property;
        if (name && ((!computed && isIdentifier(name)) || isStringLiteralLikeNode(name) || isNumericLiteral(name))) {
          let bindingOwners = owners;
          if (sharedBinding && node.name && isWithinBindingPattern(node.parent, sharedBinding)) {
            const names = new Set(Array.from(bindingIdentifiers(node.name), identifier => identifier.text));
            bindingOwners = owners.filter(owner => names.has(owner.name));
          }
          references.push({
            kind: "destructured", name, expression: node, owners: bindingOwners, pattern: node.parent, key: name.text,
          });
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
