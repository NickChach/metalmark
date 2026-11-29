import { indexTypeScriptDeclarations, type TopLevelSymbol } from "./typescript-declarations.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";

interface SymbolReport {
  configPath: string;
  symbols: TopLevelSymbol[];
}

export function collectTypeScriptSymbols(context: TypeScriptProjectContext): TopLevelSymbol[] {
  return indexTypeScriptDeclarations(context).symbols;
}

export function listTypeScriptSymbols(configFile: string): SymbolReport {
  return withTypeScriptProject(configFile, context => ({
    configPath: context.configPath,
    symbols: collectTypeScriptSymbols(context),
  }));
}
