import type { BindingName, Identifier, Node, SourceFile } from "typescript/ast";
import {
  isClassDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isTypeAliasDeclaration,
  isVariableStatement,
} from "typescript/ast/is";

type SymbolKind = "function" | "variable" | "class" | "interface" | "type-alias";

export interface TopLevelDeclaration {
  kind: SymbolKind;
  name: string;
  file: string;
  line: number;
  column: number;
  hasImplementation: boolean;
}

interface NamedDeclaration {
  kind: SymbolKind;
  node: Node;
  names: Iterable<Identifier>;
}

function* bindingIdentifiers(binding: BindingName): Iterable<Identifier> {
  if (isIdentifier(binding)) {
    if (binding.text) yield binding;
    return;
  }

  for (const element of binding.elements) {
    if (element.name) {
      yield* bindingIdentifiers(element.name);
    }
  }
}

export function* namedTopLevelDeclarations(sourceFile: SourceFile): Iterable<NamedDeclaration> {
  for (const node of sourceFile.statements) {
    if (isFunctionDeclaration(node) && node.name?.text) {
      yield { kind: "function", node, names: [node.name] };
    } else if (isClassDeclaration(node) && node.name?.text) {
      yield { kind: "class", node, names: [node.name] };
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

export function collectTopLevelDeclarations(sourceFile: SourceFile, file: string): TopLevelDeclaration[] {
  const declarations: TopLevelDeclaration[] = [];

  for (const { kind, node, names } of namedTopLevelDeclarations(sourceFile)) {
    const hasImplementation = isFunctionDeclaration(node) && node.body !== undefined;
    for (const identifier of names) {
      const position = sourceFile.getLineAndCharacterOfPosition(identifier.getStart(sourceFile));
      declarations.push({
        kind,
        name: identifier.text,
        file,
        line: position.line + 1,
        column: position.character + 1,
        hasImplementation,
      });
    }
  }
  return declarations;
}
