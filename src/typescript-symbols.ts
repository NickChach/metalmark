import { dirname } from "node:path";
import { getSymbolIdentity } from "./source-identity.ts";
import { collectTopLevelDeclarations, type TopLevelDeclaration } from "./typescript-declarations.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";

interface TopLevelSymbol {
  id: string;
  kind: TopLevelDeclaration["kind"];
  name: string;
  file: string;
  line: number;
  column: number;
}

interface SymbolReport {
  configPath: string;
  symbols: TopLevelSymbol[];
}

function summarizeDeclarations(projectDirectory: string, declarations: readonly TopLevelDeclaration[]): TopLevelSymbol[] {
  const representatives = new Map<string, { symbol: TopLevelSymbol; hasImplementation: boolean }>();

  for (const declaration of declarations) {
    const { id, file } = getSymbolIdentity(projectDirectory, declaration);
    const earlier = representatives.get(id);
    const { kind, name, line, column, hasImplementation } = declaration;
    if (!earlier || (hasImplementation && !earlier.hasImplementation)) {
      representatives.set(id, { symbol: { id, kind, name, file, line, column }, hasImplementation });
    }
  }

  return Array.from(representatives.values(), ({ symbol }) => symbol);
}

export function collectTypeScriptSymbols({ configPath, project, sourceFiles }: TypeScriptProjectContext): TopLevelSymbol[] {
  const projectDirectory = dirname(configPath);
  const symbols: TopLevelSymbol[] = [];

  for (const path of [...sourceFiles].sort()) {
    const sourceFile = project.program.getSourceFile(path);
    if (!sourceFile) {
      throw new Error(`TypeScript could not load the source file at ${path}`);
    }

    const declarations = collectTopLevelDeclarations(sourceFile, path);
    for (const symbol of summarizeDeclarations(projectDirectory, declarations)) {
      symbols.push(symbol);
    }
  }

  return symbols;
}

export function listTypeScriptSymbols(configFile: string): SymbolReport {
  return withTypeScriptProject(configFile, context => ({
    configPath: context.configPath,
    symbols: collectTypeScriptSymbols(context),
  }));
}
