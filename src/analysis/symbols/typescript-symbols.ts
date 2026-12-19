import { indexTypeScriptDeclarations } from "./typescript-declaration-index.ts";
import { collectInferredSymbolTypes, formatInferredSymbolTypes, type ReportedSymbol } from "./typescript-inferred-types.ts";
import { collectParameterSignatures, type ParameterSignature } from "./typescript-parameters.ts";
import type { ProjectInput } from "../../project/project-input.ts";
import { withTypeScriptProject } from "../../project/typescript-project.ts";
import type { ProjectReportMetadata } from "../../project/typescript-project-diagnostics.ts";

interface SymbolReport extends ProjectReportMetadata {
  symbols: ReportedSymbol[];
  parameterSignatures: ParameterSignature[];
}

export function listTypeScriptSymbols(configFile: ProjectInput): SymbolReport {
  return withTypeScriptProject(configFile, context => {
    const index = indexTypeScriptDeclarations(context);
    const { checker } = context.project;
    return {
      ...context.reportMetadata,
      symbols: formatInferredSymbolTypes(checker, index.symbols, collectInferredSymbolTypes(checker, index)),
      parameterSignatures: collectParameterSignatures(checker, index),
    };
  });
}
