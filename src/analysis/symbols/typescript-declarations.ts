import {
  isAccessorDeclaration,
  SyntaxKind, type DefaultKeyword, type EnumMember, type Identifier, type PropertyName,
  type Node, type SourceFile,
} from "typescript/ast";
import {
  isClassDeclaration,
  isConstructorDeclaration,
  isDefaultKeyword,
  isEnumDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isObjectLiteralExpression,
  isParenthesizedTypeNode,
  isPrivateIdentifier,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignatureDeclaration,
  isShorthandPropertyAssignment,
  isTypeLiteralNode,
  isVariableDeclaration,
  isStringLiteralLikeNode,
  isTypeAliasDeclaration,
  isVariableStatement,
} from "typescript/ast/is";
import { sourceLocation, staticPropertyName, unwrapExpression } from "../syntax/typescript-ast.ts";
import { bindingIdentifiers } from "../syntax/typescript-binding-patterns.ts";

type SymbolKind = "function" | "variable" | "class" | "method" | "property" | "enum" | "enum-member" | "interface" | "type-alias";

export interface TopLevelDeclaration {
  kind: SymbolKind;
  name: string;
  file: string;
  line: number;
  column: number;
  hasImplementation: boolean;
}

interface LocatedDeclaration extends TopLevelDeclaration {
  node: Node;
  nameNode: Node;
}

interface NamedDeclaration {
  kind: SymbolKind;
  node: Node;
  names: Iterable<Identifier | DefaultKeyword>;
}

function enumMemberSymbolName(enumName: string, member: EnumMember): string | undefined {
  const property = staticPropertyName(member.name);
  if (property && (isIdentifier(property.name) || isStringLiteralLikeNode(property.name))) {
    return `${enumName}.${property.key}`;
  }
}

function memberName(owner: string, separator: "." | "#", property: PropertyName): string | undefined {
  const member = staticPropertyName(property);
  if (member) {
    const { name, key } = member;
    // Quote public keys that could be mistaken for private identifiers or quoted keys.
    const qualifiedKey = !isPrivateIdentifier(name) && /^[#"]/u.test(key) ? JSON.stringify(key) : key;
    return `${owner}${separator}${qualifiedKey}`;
  }
}

const parameterPropertyModifiers = new Set([
  SyntaxKind.PublicKeyword, SyntaxKind.ProtectedKeyword, SyntaxKind.PrivateKeyword,
  SyntaxKind.ReadonlyKeyword, SyntaxKind.OverrideKeyword,
]);

function* namedTopLevelDeclarations(sourceFile: SourceFile): Iterable<NamedDeclaration> {
  for (const node of sourceFile.statements) {
    if (isFunctionDeclaration(node) || isClassDeclaration(node)) {
      const name = node.name?.text ? node.name : node.modifiers?.find(isDefaultKeyword);
      if (name) {
        yield { kind: isFunctionDeclaration(node) ? "function" : "class", node, names: [name] };
      }
    } else if (isEnumDeclaration(node) && node.name.text) {
      yield { kind: "enum", node, names: [node.name] };
    } else if (isInterfaceDeclaration(node) && node.name.text) {
      yield { kind: "interface", node, names: [node.name] };
    } else if (isTypeAliasDeclaration(node) && node.name.text) {
      yield { kind: "type-alias", node, names: [node.name] };
    } else if (isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        yield { kind: "variable", node: declaration, names: bindingIdentifiers(declaration.name) };
      }
    }
  }
}

export function* locatedDeclarations(sourceFile: SourceFile, file: string): Iterable<LocatedDeclaration> {
  function describe(kind: SymbolKind, name: string, node: Node, nameNode: Node, hasImplementation = false) {
    return {
      node,
      nameNode,
      kind,
      name,
      file,
      ...sourceLocation(sourceFile, nameNode),
      hasImplementation,
    };
  }

  for (const { kind, node, names } of namedTopLevelDeclarations(sourceFile)) {
    const hasImplementation = isFunctionDeclaration(node) && node.body !== undefined;
    for (const name of names) {
      yield describe(kind, isDefaultKeyword(name) ? "default" : name.text, node, name, hasImplementation);
    }
    if (isClassDeclaration(node)) {
      const owner = node.name?.text || "default";
      for (const member of node.members) {
        if (isConstructorDeclaration(member) && member.body) {
          for (const parameter of member.parameters) {
            if (isIdentifier(parameter.name)
              && parameter.modifiers?.some(({ kind }) => parameterPropertyModifiers.has(kind))) {
              yield describe("property", `${owner}#${parameter.name.text}`, parameter, parameter.name);
            }
          }
        }
        if (!isMethodDeclaration(member) && !isPropertyDeclaration(member) && !isAccessorDeclaration(member)) continue;
        const separator = member.modifiers?.some(modifier => modifier.kind === SyntaxKind.StaticKeyword) ? "." : "#";
        const name = memberName(owner, separator, member.name);
        if (name === undefined) continue;
        const method = isMethodDeclaration(member);
        yield describe(method ? "method" : "property", name, member, member.name, method && !!member.body);
      }
    } else if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) {
      let body = isInterfaceDeclaration(node) ? node : node.type;
      while (isParenthesizedTypeNode(body)) body = body.type;
      if (!isInterfaceDeclaration(body) && !isTypeLiteralNode(body)) continue;
      const members = body.members;
      for (const member of members) {
        if (!isPropertySignatureDeclaration(member)) continue;
        const name = memberName(node.name.text, "#", member.name);
        if (name !== undefined) yield describe("property", name, member, member.name);
      }
    } else if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer) {
      const initializer = unwrapExpression(node.initializer);
      if (!isObjectLiteralExpression(initializer)) continue;
      for (const member of initializer.properties) {
        if (!isPropertyAssignment(member) && !isShorthandPropertyAssignment(member) && !isAccessorDeclaration(member)) continue;
        const name = memberName(node.name.text, ".", member.name);
        if (name !== undefined) yield describe("property", name, member, member.name);
      }
    } else if (isEnumDeclaration(node)) {
      for (const member of node.members) {
        const name = enumMemberSymbolName(node.name.text, member);
        if (name === undefined) continue;
        yield describe("enum-member", name, member, member.name);
      }
    }
  }
}

export function collectTopLevelDeclarations(sourceFile: SourceFile, file: string): TopLevelDeclaration[] {
  return Array.from(locatedDeclarations(sourceFile, file), ({ node, nameNode, ...declaration }) => declaration);
}
