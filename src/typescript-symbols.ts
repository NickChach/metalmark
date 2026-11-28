import type { BindingName, Identifier, SourceFile } from "typescript/ast";
import {
  isClassDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isTypeAliasDeclaration,
  isVariableStatement,
} from "typescript/ast/is";
import { withTypeScriptProject } from "./typescript-project.ts";

type SymbolKind = "function" | "variable" | "class" | "interface" | "type-alias";

interface TopLevelSymbol {
  id: string;
  kind: SymbolKind;
  name: string;
  file: string;
  line: number;
  column: number;
}

interface SymbolReport {
  configPath: string;
  symbols: TopLevelSymbol[];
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

function collectTopLevelSymbols(sourceFile: SourceFile, file: string): TopLevelSymbol[] {
  const declarations = new Map<string, { symbol: TopLevelSymbol; hasBody: boolean }>();

  function addDeclaration(kind: SymbolKind, identifier: Identifier | undefined, hasBody = false) {
    if (!identifier?.text) {
      return;
    }

    const name = identifier.text;
    const id = `${kind}:${file}#${name}`;
    const earlierDeclaration = declarations.get(id);
    if (earlierDeclaration && (!hasBody || earlierDeclaration.hasBody)) {
      return;
    }

    const position = sourceFile.getLineAndCharacterOfPosition(identifier.getStart(sourceFile));
    declarations.set(id, {
      symbol: { id, kind, name, file, line: position.line + 1, column: position.character + 1 },
      hasBody,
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

  return Array.from(declarations.values(), ({ symbol }) => symbol);
}

export function listTypeScriptSymbols(configFile: string): SymbolReport {
  return withTypeScriptProject(configFile, ({ configPath, project, sourceFiles, relativePath }) => {
    const symbols: TopLevelSymbol[] = [];

    for (const path of sourceFiles.sort()) {
      const sourceFile = project.program.getSourceFile(path);
      if (!sourceFile) {
        throw new Error(`TypeScript could not load the source file at ${path}`);
      }

      for (const symbol of collectTopLevelSymbols(sourceFile, relativePath(path))) {
        symbols.push(symbol);
      }
    }

    return { configPath, symbols };
  });
}
