import {
  SyntaxKind, type BindingElement, type BindingName, type DefaultKeyword, type EnumMember, type Identifier, type PropertyName,
  type Node, type SourceFile,
} from "typescript/ast";
import {
  isBindingElement,
  isClassDeclaration,
  isComputedPropertyName,
  isDefaultKeyword,
  isEnumDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isNumericLiteral,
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
import { sourceLocation, unwrapExpression } from "./typescript-ast.ts";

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

export function* bindingIdentifiers(binding: BindingName): Iterable<Identifier> {
  const pending = [binding];
  for (let name = pending.pop(); name; name = pending.pop()) {
    if (isIdentifier(name)) {
      if (name.text) yield name;
      continue;
    }
    const { elements } = name;
    for (let index = elements.length - 1; index >= 0; index--) {
      const element = elements[index];
      if (element.name) pending.push(element.name);
    }
  }
}

function isWithinBindingPattern(pattern: Node, root: BindingName): boolean {
  for (let current = pattern; ; ) {
    if (current === root) return true;
    const binding = current.parent;
    if (!binding || !isBindingElement(binding) || binding.name !== current || !binding.parent) return false;
    current = binding.parent;
  }
}

export function bindingElementOwners<Owner extends { name: string }>(
  element: BindingElement,
  root: BindingName,
  owners: readonly Owner[],
): readonly Owner[] | undefined {
  if (!element.name || !element.parent || !isWithinBindingPattern(element.parent, root)) return;
  const names = new Set(Array.from(bindingIdentifiers(element.name), identifier => identifier.text));
  return owners.filter(owner => names.has(owner.name));
}

function enumMemberSymbolName(enumName: string, member: EnumMember): string | undefined {
  if (isIdentifier(member.name)) return `${enumName}.${member.name.text}`;
  const name = isComputedPropertyName(member.name) ? member.name.expression : member.name;
  if (isStringLiteralLikeNode(name)) return `${enumName}.${name.text}`;
}

function memberName(owner: string, separator: "." | "#", property: PropertyName): string | undefined {
  const name = isComputedPropertyName(property) ? property.expression : property;
  if (isComputedPropertyName(property) && !isStringLiteralLikeNode(name) && !isNumericLiteral(name)) return;
  if ("text" in name && typeof name.text === "string") {
    // Quote public keys that could be mistaken for private identifiers or quoted keys.
    const key = !isPrivateIdentifier(name) && /^[#"]/u.test(name.text) ? JSON.stringify(name.text) : name.text;
    return `${owner}${separator}${key}`;
  }
}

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
      for (const member of node.members) {
        if (!isMethodDeclaration(member) && !isPropertyDeclaration(member)) continue;
        const separator = member.modifiers?.some(modifier => modifier.kind === SyntaxKind.StaticKeyword) ? "." : "#";
        const name = memberName(node.name?.text || "default", separator, member.name);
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
        if (!isPropertyAssignment(member) && !isShorthandPropertyAssignment(member)) continue;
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
