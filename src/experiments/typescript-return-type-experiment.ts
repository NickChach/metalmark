import { isFunctionDeclaration } from "typescript/ast/is";
import { runSourceTransformation } from "./typescript-source-edits.ts";
import { findEditedDeclaration, findFunction } from "./typescript-transformation-targets.ts";

export function experimentWithTypeScriptReturnType(configFile: string, symbolId: string, proposedType: string) {
  const returnType = proposedType.trim();
  if (!returnType) throw new Error("--return-type requires a TypeScript return type.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    const start = node.type?.getStart(source) ?? node.body?.getStart(source);
    if (start === undefined) throw new Error("The selected function requires a return annotation or a function body.");

    const end = node.type?.end ?? start;
    const replacement = node.type ? returnType : `: ${returnType} `;
    const typeStart = start + (node.type ? 0 : 2);
    const typeEnd = typeStart + returnType.length;
    const declarationEnd = node.end + replacement.length - (end - start);
    const path = source.fileName;
    const declarationStart = node.getStart(source);
    return {
      edits: [{ source, start, end, replacement }],
      validate({ project: { program } }) {
        const edited = findEditedDeclaration(
          program, { path, start: declarationStart, end: declarationEnd }, { start: typeStart, end: typeEnd },
          isFunctionDeclaration,
        );
        if (!edited || edited.declaration.type?.getStart(edited.source) !== typeStart
          || edited.declaration.type.end !== typeEnd) {
          throw new Error("--return-type must be a single valid TypeScript return type.");
        }
      },
    };
  });
  return { configPath: report.configPath, symbolId, returnType,
    introducedDiagnostics: report.introducedDiagnostics, resolvedDiagnostics: report.resolvedDiagnostics };
}
