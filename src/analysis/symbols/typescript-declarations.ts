import type { DefaultKeyword, Identifier, Node, SourceFile, Statement } from "typescript/ast";
import {
  isClassDeclaration, isDefaultKeyword, isEnumDeclaration, isFunctionDeclaration, isInterfaceDeclaration,
  isTypeAliasDeclaration, isVariableStatement,
} from "typescript/ast/is";
import { sourceLocation } from "../syntax/typescript-ast.ts";
import { bindingIdentifiers } from "../syntax/typescript-binding-patterns.ts";
import { memberDeclarations, type MemberDeclaration } from "./typescript-member-declarations.ts";

type TopLevelKind = "function" | "variable" | "class" | "enum" | "interface" | "type-alias";

export interface TopLevelDeclaration {
  kind: TopLevelKind | MemberDeclaration["kind"];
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
  kind: TopLevelKind;
  node: Node;
  names: Iterable<Identifier | DefaultKeyword>;
}

function* namedTopLevelDeclarations(statements: readonly Statement[]): Iterable<NamedDeclaration> {
  for (const node of statements) {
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

export function* locatedDeclarations(sourceFile: SourceFile, file: string, statements: readonly Statement[] = sourceFile.statements): Iterable<LocatedDeclaration> {
  function describe(kind: TopLevelDeclaration["kind"], name: string, node: Node, nameNode: Node, hasImplementation = false) {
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

  for (const { kind, node, names } of namedTopLevelDeclarations(statements)) {
    const hasImplementation = isFunctionDeclaration(node) && node.body !== undefined;
    for (const name of names) {
      yield describe(kind, isDefaultKeyword(name) ? "default" : name.text, node, name, hasImplementation);
    }
    for (const member of memberDeclarations(node)) {
      yield describe(member.kind, member.name, member.node, member.nameNode, member.hasImplementation);
    }
  }
}

export function collectTopLevelDeclarations(sourceFile: SourceFile, file: string): TopLevelDeclaration[] {
  return Array.from(locatedDeclarations(sourceFile, file), ({ node, nameNode, ...declaration }) => declaration);
}
