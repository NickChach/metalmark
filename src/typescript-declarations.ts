import { dirname } from "node:path";
import { SyntaxKind, type BindingName, type EnumMember, type Identifier, type PropertyName, type Node, type SourceFile } from "typescript/ast";
import {
  isClassDeclaration,
  isComputedPropertyName,
  isEnumDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isNumericLiteral,
  isObjectLiteralExpression,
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
import { TypeFormatFlags, type NodeHandle, type Type } from "typescript/sync";
import { unwrapExpression } from "./typescript-ast.ts";
import { getSymbolIdentity, relativeSourcePath } from "./source-identity.ts";
import type { TypeScriptProjectContext } from "./typescript-project.ts";

type SymbolKind = "function" | "variable" | "class" | "method" | "property" | "enum" | "enum-member" | "interface" | "type-alias";

export interface TopLevelDeclaration {
  kind: SymbolKind;
  name: string;
  file: string;
  line: number;
  column: number;
  hasImplementation: boolean;
}

export interface TopLevelSymbol {
  id: string;
  kind: SymbolKind;
  name: string;
  file: string;
  line: number;
  column: number;
  inferredType?: string;
}

interface LocatedDeclaration extends TopLevelDeclaration {
  node: Node;
  nameNode: Node;
}

interface SourceDeclarations {
  source: SourceFile;
  file: string;
  declarations: ReadonlyMap<Node, readonly TopLevelSymbol[]>;
  inferredValueTypes: ReadonlyMap<TopLevelSymbol, Type>;
}

interface IndexedSourceFile extends SourceDeclarations {
  variableBindings: ReadonlyMap<Node, TopLevelSymbol>;
}

export interface TypeScriptDeclarationIndex {
  symbols: TopLevelSymbol[];
  sourceFiles(): Iterable<SourceDeclarations>;
  resolveDeclaration(handle: NodeHandle): { symbol: TopLevelSymbol; enumOwner?: TopLevelSymbol } | undefined;
  resolveVariable(handle: NodeHandle): TopLevelSymbol | undefined;
}

interface NamedDeclaration {
  kind: SymbolKind;
  node: Node;
  names: Iterable<Identifier>;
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
    if (isFunctionDeclaration(node) && node.name?.text) {
      yield { kind: "function", node, names: [node.name] };
    } else if (isClassDeclaration(node) && node.name?.text) {
      yield { kind: "class", node, names: [node.name] };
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

function* locatedDeclarations(sourceFile: SourceFile, file: string): Iterable<LocatedDeclaration> {
  function describe(kind: SymbolKind, name: string, node: Node, nameNode: Node, hasImplementation = false) {
    const position = sourceFile.getLineAndCharacterOfPosition(nameNode.getStart(sourceFile));
    return {
      node,
      nameNode,
      kind,
      name,
      file,
      line: position.line + 1,
      column: position.character + 1,
      hasImplementation,
    };
  }

  for (const { kind, node, names } of namedTopLevelDeclarations(sourceFile)) {
    const hasImplementation = isFunctionDeclaration(node) && node.body !== undefined;
    for (const identifier of names) {
      yield describe(kind, identifier.text, node, identifier, hasImplementation);
    }
    if (isClassDeclaration(node) && node.name) {
      for (const member of node.members) {
        if (!isMethodDeclaration(member) && !isPropertyDeclaration(member)) continue;
        const separator = member.modifiers?.some(modifier => modifier.kind === SyntaxKind.StaticKeyword) ? "." : "#";
        const name = memberName(node.name.text, separator, member.name);
        if (name === undefined) continue;
        const method = isMethodDeclaration(member);
        yield describe(method ? "method" : "property", name, member, member.name, method && !!member.body);
      }
    } else if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) {
      const body = isInterfaceDeclaration(node) ? node : node.type;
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

function hasInferredType(node: Node): boolean {
  if (isVariableDeclaration(node) || isPropertyDeclaration(node)) return !node.type;
  if (isFunctionDeclaration(node) || isMethodDeclaration(node)) return !!node.body && !node.type;
  return isPropertyAssignment(node) || isShorthandPropertyAssignment(node);
}

export function collectTopLevelDeclarations(sourceFile: SourceFile, file: string): TopLevelDeclaration[] {
  return Array.from(locatedDeclarations(sourceFile, file), ({ node, nameNode, ...declaration }) => declaration);
}

/** The AST nodes in this index belong to the project's live compiler snapshot. */
export function indexTypeScriptDeclarations(
  { configPath, project, sourceFiles }: TypeScriptProjectContext,
): TypeScriptDeclarationIndex {
  const directory = dirname(configPath);
  const { checker, program } = project;
  const files = new Map<SourceFile["path"], IndexedSourceFile>();
  const symbols: TopLevelSymbol[] = [];

  for (const path of [...sourceFiles].sort()) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`TypeScript could not load the source file at ${path}`);

    const declarations = new Map<Node, TopLevelSymbol[]>();
    const variableBindings = new Map<Node, TopLevelSymbol>();
    const inferredValueTypes = new Map<TopLevelSymbol, Type>();
    const typeCandidates: { symbol: TopLevelSymbol; nameNode: Node; node: Node }[] = [];
    const representatives = new Map<string, { symbol: TopLevelSymbol; hasImplementation: boolean }>();
    for (const declaration of locatedDeclarations(source, path)) {
      const { id, file } = getSymbolIdentity(directory, declaration);
      const { node, nameNode, kind, name, line, column, hasImplementation } = declaration;
      const symbol: TopLevelSymbol = { id, kind, name, file, line, column };
      if (hasInferredType(node)) typeCandidates.push({ symbol, nameNode, node });
      if (kind === "variable" && nameNode.parent) variableBindings.set(nameNode.parent, symbol);
      const bindings = declarations.get(node);
      if (bindings) {
        bindings.push(symbol);
      } else {
        declarations.set(node, [symbol]);
      }

      const earlier = representatives.get(id);
      if (!earlier || (hasImplementation && !earlier.hasImplementation)) {
        representatives.set(id, { symbol, hasImplementation });
      }
    }

    if (typeCandidates.length) {
      const types = checker.getTypeAtLocation(typeCandidates.map(({ nameNode }) => nameNode));
      for (const [position, { symbol, node }] of typeCandidates.entries()) {
        const type = types[position];
        if (type.isErrorType()) continue;
        symbol.inferredType = checker.typeToString(type, node, TypeFormatFlags.NoTruncation);
        if (symbol.kind === "variable" || symbol.kind === "property") inferredValueTypes.set(symbol, type);
      }
    }

    files.set(source.path, { source, file: relativeSourcePath(directory, path), declarations, variableBindings, inferredValueTypes });
    for (const { symbol } of representatives.values()) {
      symbols.push(symbol);
    }
  }

  return {
    symbols,
    *sourceFiles() {
      for (const { source, file, declarations, inferredValueTypes } of files.values()) {
        yield { source, file, declarations, inferredValueTypes };
      }
    },
    resolveDeclaration(handle) {
      const declarations = files.get(handle.path)?.declarations;
      if (!declarations) return;
      const node = handle.resolve();
      if (!node) return;
      const symbol = declarations.get(node)?.[0];
      if (!symbol) return;

      const enumOwner = symbol.kind === "enum-member" && node.parent
        ? declarations.get(node.parent)?.[0]
        : undefined;
      return { symbol, enumOwner };
    },
    resolveVariable(handle) {
      const bindings = files.get(handle.path)?.variableBindings;
      if (!bindings) return;
      const node = handle.resolve();
      return node && bindings.get(node);
    },
  };
}
