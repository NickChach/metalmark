import { isFunctionDeclaration } from "typescript/ast/is";
import { type ExperimentInput, runSourceTransformation } from "../engine/run-transformation.ts";
import { editedDeclarationSpan, findEditedDeclaration, findFunction } from "../transformation-targets.ts";

export function experimentWithTypeScriptReturnType(configFile: ExperimentInput, symbolId: string, proposedType: string) {
  const returnType = proposedType.trim();
  if (!returnType) throw new Error("--return-type requires a TypeScript return type.");

  const result = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    const start = node.type?.getStart(source) ?? node.body?.getStart(source);
    if (start === undefined) throw new Error("The selected function requires a return annotation or a function body.");

    const end = node.type?.end ?? start;
    const replacement = node.type ? returnType : `: ${returnType} `;
    const typeStart = start + (node.type ? 0 : 2);
    const typeEnd = typeStart + returnType.length;
    const edit = { source, start, end, replacement };
    const span = editedDeclarationSpan(node, edit);
    return {
      edits: [edit],
      validate({ project: { program } }) {
        const edited = findEditedDeclaration(program, span, { start: typeStart, end: typeEnd }, isFunctionDeclaration);
        if (!edited || edited.declaration.type?.getStart(edited.source) !== typeStart
          || edited.declaration.type.end !== typeEnd) {
          throw new Error("--return-type must be a single valid TypeScript return type.");
        }
      },
    };
  });
  return { ...result, transformation: { kind: "return-type", symbolId, returnType } as const };
}
