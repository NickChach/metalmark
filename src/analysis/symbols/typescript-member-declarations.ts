import { isAccessorDeclaration, SyntaxKind, type Node, type PropertyName } from "typescript/ast";
import {
  isClassDeclaration, isConstructorDeclaration, isEnumDeclaration, isIdentifier, isInterfaceDeclaration,
  isMethodDeclaration, isMethodSignatureDeclaration, isObjectLiteralExpression, isParenthesizedTypeNode, isPrivateIdentifier,
  isPropertyAssignment, isPropertyDeclaration, isPropertySignatureDeclaration, isShorthandPropertyAssignment,
  isStringLiteralLikeNode, isTypeAliasDeclaration, isTypeLiteralNode, isVariableDeclaration,
} from "typescript/ast/is";
import { staticPropertyName, unwrapExpression } from "../syntax/typescript-ast.ts";

export interface MemberDeclaration {
  kind: "method" | "property" | "enum-member";
  name: string;
  node: Node;
  nameNode: Node;
  hasImplementation?: boolean;
}

export function memberName(property: PropertyName, symbolName?: (node: Node) => string | undefined) {
  const member = staticPropertyName(property);
  if (!member) return symbolName?.(property);
  const { name, key } = member;
  // Keep string keys distinct from private names, quoted strings and well-known symbols.
  return !isPrivateIdentifier(name) && (/^[#"]/u.test(key) || key.startsWith("[Symbol.")) ? JSON.stringify(key) : key;
}

function namedMember(
  node: Node & { name: PropertyName },
  ownerPrefix: string,
  kind: "method" | "property" = "property",
  hasImplementation = false,
  symbolName?: (node: Node) => string | undefined,
): MemberDeclaration | undefined {
  const qualifiedKey = memberName(node.name, symbolName);
  if (qualifiedKey === undefined) return;
  return { kind, name: ownerPrefix + qualifiedKey, node, nameNode: node.name, hasImplementation };
}

const parameterPropertyModifiers = new Set([
  SyntaxKind.PublicKeyword, SyntaxKind.ProtectedKeyword, SyntaxKind.PrivateKeyword,
  SyntaxKind.ReadonlyKeyword, SyntaxKind.OverrideKeyword,
]);

export function* memberDeclarations(node: Node, symbolName?: (node: Node) => string | undefined): Iterable<MemberDeclaration> {
  if (isClassDeclaration(node)) {
    const owner = node.name?.text || "default";
    for (const member of node.members) {
      if (isConstructorDeclaration(member) && member.body) {
        for (const parameter of member.parameters) {
          if (isIdentifier(parameter.name)
            && parameter.modifiers?.some(({ kind }) => parameterPropertyModifiers.has(kind))) {
            yield {
              kind: "property", name: `${owner}#${parameter.name.text}`, node: parameter, nameNode: parameter.name,
            };
          }
        }
      }
      if (!isMethodDeclaration(member) && !isPropertyDeclaration(member) && !isAccessorDeclaration(member)) continue;
      const separator = member.modifiers?.some(modifier => modifier.kind === SyntaxKind.StaticKeyword) ? "." : "#";
      const method = isMethodDeclaration(member);
      const declaration = namedMember(member, owner + separator, method ? "method" : "property", method && !!member.body, symbolName);
      if (declaration) yield declaration;
    }
  } else if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) {
    let body = isInterfaceDeclaration(node) ? node : node.type;
    while (isParenthesizedTypeNode(body)) body = body.type;
    if (!isInterfaceDeclaration(body) && !isTypeLiteralNode(body)) return;
    for (const member of body.members) {
      const method = isMethodSignatureDeclaration(member);
      if (!method && !isPropertySignatureDeclaration(member)) continue;
      const declaration = namedMember(member, node.name.text + "#", method ? "method" : "property");
      if (declaration) yield declaration;
    }
  } else if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer) {
    const initializer = unwrapExpression(node.initializer);
    if (!isObjectLiteralExpression(initializer)) return;
    for (const member of initializer.properties) {
      const method = isMethodDeclaration(member);
      if (!method && !isPropertyAssignment(member) && !isShorthandPropertyAssignment(member) && !isAccessorDeclaration(member)) continue;
      const declaration = namedMember(member, node.name.text + ".", method ? "method" : "property", method && !!member.body, symbolName);
      if (declaration) yield declaration;
    }
  } else if (isEnumDeclaration(node)) {
    for (const member of node.members) {
      const property = staticPropertyName(member.name);
      if (property && (isIdentifier(property.name) || isStringLiteralLikeNode(property.name))) {
        yield {
          kind: "enum-member", name: `${node.name.text}.${property.key}`, node: member, nameNode: member.name,
        };
      }
    }
  }
}
