import { indexTypeScriptDeclarations } from "./typescript-declaration-index.ts";
import { collectInferredSymbolTypes, formatInferredSymbolTypes, type ReportedSymbol } from "./typescript-inferred-types.ts";
import { collectParameterSignatures, type ParameterSignature } from "./typescript-parameters.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";

interface SymbolReport {
  configPath: string;
  symbols: ReportedSymbol[];
  parameterSignatures: ParameterSignature[];
}

export function collectTypeScriptSymbols(context: TypeScriptProjectContext): ReportedSymbol[] {
  const index = indexTypeScriptDeclarations(context);
  const { checker } = context.project;
  return formatInferredSymbolTypes(checker, index.symbols, collectInferredSymbolTypes(checker, index));
}

export function listTypeScriptSymbols(configFile: string): SymbolReport {
  return withTypeScriptProject(configFile, context => {
    const index = indexTypeScriptDeclarations(context);
    const { checker } = context.project;
    return {
      configPath: context.configPath,
      symbols: formatInferredSymbolTypes(checker, index.symbols, collectInferredSymbolTypes(checker, index)),
      parameterSignatures: collectParameterSignatures(checker, index),
    };
  });
}
