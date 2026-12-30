import { SyntaxKind } from "typescript/ast";
import { isFunctionDeclaration } from "typescript/ast/is";
import { type ExperimentInput, runSourceTransformation } from "../engine/run-transformation.ts";
import { editedDeclarationSpan, findEditedDeclaration, findFunction, token } from "../transformation-targets.ts";

export function deleteTypeScriptFunction(configFile: ExperimentInput, symbolId: string) {
  const result = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    return { edits: [{ source, start: node.getStart(source, true), end: node.end, replacement: "" }] };
  });
  return { ...result, transformation: { kind: "delete-function", symbolId } as const };
}

export function replaceTypeScriptParameters(configFile: ExperimentInput, symbolId: string, parameters: string) {
  const result = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    const start = token(node, source, SyntaxKind.OpenParenToken)?.end;
    const end = token(node, source, SyntaxKind.CloseParenToken)?.getStart(source);
    if (start === undefined || end === undefined) throw new Error("The selected function requires a complete parameter list.");

    const replacementEnd = start + parameters.length;
    const edit = { source, start, end, replacement: parameters };
    const span = editedDeclarationSpan(node, edit);
    return {
      edits: [edit],
      validate({ project: { program } }) {
        const edited = findEditedDeclaration(program, span, { start, end: replacementEnd }, isFunctionDeclaration);
        const closeParen = edited && token(edited.declaration, edited.source, SyntaxKind.CloseParenToken);
        if (!edited || closeParen?.getStart(edited.source) !== replacementEnd) {
          throw new Error("--parameters must be a TypeScript parameter list without the enclosing parentheses.");
        }
      },
    };
  });
  return { ...result, transformation: { kind: "replace-parameters", symbolId, parameters } as const };
}
