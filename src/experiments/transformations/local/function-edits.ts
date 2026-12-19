import { SyntaxKind } from "typescript/ast";
import { isFunctionDeclaration } from "typescript/ast/is";
import type { ProjectInput } from "../../../project/project-input.ts";
import { runSourceTransformation } from "../engine/run-transformation.ts";
import { findEditedDeclaration, findFunction, token } from "../transformation-targets.ts";

export function deleteTypeScriptFunction(configFile: ProjectInput, symbolId: string) {
  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    return { edits: [{ source, start: node.getStart(source, true), end: node.end, replacement: "" }] };
  });
  return { ...report, operation: "delete-function", symbolId };
}

export function replaceTypeScriptParameters(configFile: ProjectInput, symbolId: string, parameters: string) {
  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    const start = token(node, source, SyntaxKind.OpenParenToken)?.end;
    const end = token(node, source, SyntaxKind.CloseParenToken)?.getStart(source);
    if (start === undefined || end === undefined) throw new Error("The selected function requires a complete parameter list.");

    const declarationStart = node.getStart(source);
    const replacementEnd = start + parameters.length;
    const declarationEnd = node.end + replacementEnd - end;
    const path = source.fileName;
    return {
      edits: [{ source, start, end, replacement: parameters }],
      validate({ project: { program } }) {
        const edited = findEditedDeclaration(
          program, { path, start: declarationStart, end: declarationEnd }, { start, end: replacementEnd },
          isFunctionDeclaration,
        );
        const closeParen = edited && token(edited.declaration, edited.source, SyntaxKind.CloseParenToken);
        if (!edited || closeParen?.getStart(edited.source) !== replacementEnd) {
          throw new Error("--parameters must be a TypeScript parameter list without the enclosing parentheses.");
        }
      },
    };
  });
  return { ...report, operation: "replace-parameters", symbolId, parameters };
}
