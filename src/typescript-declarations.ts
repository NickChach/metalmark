import type { BindingName, Identifier, SourceFile } from "typescript/ast";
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

function* bindingIdentifiers(binding: BindingName): Iterable<Identifier> {
  if (isIdentifier(binding)) {
    yield binding;
    return;
  }

  for (const element of binding.elements) {
    if (element.name) {
      yield* bindingIdentifiers(element.name);
    }
  }
}

export function collectTopLevelDeclarations(sourceFile: SourceFile, file: string): TopLevelDeclaration[] {
  const declarations: TopLevelDeclaration[] = [];

  function addDeclaration(kind: SymbolKind, identifier: Identifier | undefined, hasImplementation = false) {
    if (!identifier?.text) {
      return;
    }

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

  for (const statement of sourceFile.statements) {
    if (isFunctionDeclaration(statement)) {
      addDeclaration("function", statement.name, statement.body !== undefined);
    } else if (isClassDeclaration(statement)) {
      addDeclaration("class", statement.name);
    } else if (isInterfaceDeclaration(statement)) {
      addDeclaration("interface", statement.name);
    } else if (isTypeAliasDeclaration(statement)) {
      addDeclaration("type-alias", statement.name);
    } else if (isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const identifier of bindingIdentifiers(declaration.name)) {
          addDeclaration("variable", identifier);
        }
      }
    }
  }

  return declarations;
}
