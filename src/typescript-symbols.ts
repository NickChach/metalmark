import { indexTypeScriptDeclarations, type TopLevelSymbol } from "./typescript-declarations.ts";
import { collectParameterSignatures, type ParameterSignature } from "./typescript-parameters.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";

interface SymbolReport {
  configPath: string;
  symbols: TopLevelSymbol[];
  parameterSignatures: ParameterSignature[];
}

export function collectTypeScriptSymbols(context: TypeScriptProjectContext): TopLevelSymbol[] {
  return indexTypeScriptDeclarations(context).symbols;
}

export function listTypeScriptSymbols(configFile: string): SymbolReport {
  return withTypeScriptProject(configFile, context => {
    const index = indexTypeScriptDeclarations(context);
    return {
      configPath: context.configPath,
      symbols: index.symbols,
      parameterSignatures: collectParameterSignatures(context.project.checker, index),
    };
  });
}
