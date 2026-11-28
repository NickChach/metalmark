import { isFunctionDeclaration } from "typescript/ast/is";
import { withTypeScriptProject } from "./typescript-project.ts";

interface FunctionSymbol {
  id: string;
  kind: "function";
  name: string;
  file: string;
  line: number;
  column: number;
}

interface SymbolReport {
  configPath: string;
  symbols: FunctionSymbol[];
}

export function listTypeScriptSymbols(configFile: string): SymbolReport {
  return withTypeScriptProject(configFile, ({ configPath, project, sourceFiles, relativePath }) => {
    const symbols: FunctionSymbol[] = [];

    for (const path of sourceFiles.sort()) {
      const sourceFile = project.program.getSourceFile(path);
      if (!sourceFile) {
        throw new Error(`TypeScript could not load the source file at ${path}`);
      }

      const declarations = new Map<string, { nameOffset: number; hasBody: boolean }>();
      for (const statement of sourceFile.statements) {
        if (!isFunctionDeclaration(statement) || !statement.name?.text) {
          continue;
        }

        const name = statement.name.text;
        const earlierDeclaration = declarations.get(name);
        const hasBody = statement.body !== undefined;
        if (!earlierDeclaration || (!earlierDeclaration.hasBody && hasBody)) {
          declarations.set(name, { nameOffset: statement.name.getStart(sourceFile), hasBody });
        }
      }

      const file = relativePath(path);
      for (const [name, { nameOffset }] of declarations) {
        const position = sourceFile.getLineAndCharacterOfPosition(nameOffset);
        symbols.push({
          id: `function:${file}#${name}`,
          kind: "function",
          name,
          file,
          line: position.line + 1,
          column: position.character + 1,
        });
      }
    }

    return { configPath, symbols };
  });
}
