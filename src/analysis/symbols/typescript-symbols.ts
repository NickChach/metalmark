import { indexTypeScriptDeclarations } from "./typescript-declaration-index.ts";
import { mappedDeclarations } from "../source-mapping/mapped-declarations.ts";
import { collectInferredSymbolTypes, formatInferredSymbolTypes } from "./typescript-inferred-types.ts";
import { collectParameterSignatures } from "./typescript-parameters.ts";
import type { ProjectInput } from "../../project/project-input.ts";
import { sourceMappings } from "../../project/content-mappers/source-mappings.ts";
import { withTypeScriptProject } from "../../project/typescript-project.ts";

export function listTypeScriptSymbols(configFile: ProjectInput) {
  return withTypeScriptProject(configFile, context => {
    const index = indexTypeScriptDeclarations(context);
    const { checker } = context.project;
    const sources = sourceMappings(context);
    const declarations = sources.mapped.size ? mappedDeclarations(index, sources) : undefined;
    const symbols = formatInferredSymbolTypes(checker, index, collectInferredSymbolTypes(checker, index));
    const parameterSignatures = collectParameterSignatures(checker, index);
    return {
      ...context.reportMetadata,
      symbols: declarations ? declarations.symbols(symbols) : symbols,
      parameterSignatures: declarations ? declarations.signatures(parameterSignatures) : parameterSignatures,
    };
  });
}
