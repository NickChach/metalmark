import { SyntaxKind, type Node } from "typescript/ast";
import { isInterfaceDeclaration, isPropertySignatureDeclaration } from "typescript/ast/is";
import { staticPropertyName } from "../../../analysis/syntax/typescript-ast.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import { runSourceTransformation } from "../engine/run-transformation.ts";
import { findEditedDeclaration, findInterface, token } from "../transformation-targets.ts";

export function editTypeScriptInterfaceProperty(configFile: ProjectInput, symbolId: string, property: string, propertyType: string) {
  propertyType = propertyType.trim();
  if (!propertyType) throw new Error("--property-type requires a TypeScript type.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findInterface(context, symbolId);
    const matches = node.members.filter(member => "name" in member && staticPropertyName(member.name as Node)?.key === property);
    const member = matches[0];
    if (matches.length > 1 || (member && !isPropertySignatureDeclaration(member))) {
      throw new Error(`The selected interface has an ambiguous or non-property member named "${property}".`);
    }

    const untypedMemberEnd = member && (token(member, source, SyntaxKind.QuestionToken)?.end ?? member.name.end);
    const start = member?.type?.getStart(source) ?? untypedMemberEnd
      ?? token(node, source, SyntaxKind.CloseBraceToken)?.getStart(source);
    if (start === undefined) throw new Error("The selected interface requires a closing brace.");

    const end = member?.type?.end ?? start;
    const prefix = member?.type ? "" : member ? ": " : `\n  ${JSON.stringify(property)}: `;
    const replacement = prefix + propertyType + (member ? "" : ";\n");
    const typeStart = start + prefix.length;
    const typeEnd = typeStart + propertyType.length;
    const declarationStart = node.getStart(source);
    const declarationEnd = node.end + replacement.length - (end - start);
    const memberCount = node.members.length + (member ? 0 : 1);
    const path = source.fileName;
    return {
      edits: [{ source, start, end, replacement }],
      validate({ project: { program } }) {
        const edited = findEditedDeclaration(
          program, { path, start: declarationStart, end: declarationEnd }, { start: typeStart, end: typeEnd },
          isInterfaceDeclaration,
        );
        if (edited && edited.declaration.members.length === memberCount) {
          const updated = edited.declaration.members.find(member =>
            "name" in member && staticPropertyName(member.name as Node)?.key === property);
          if (updated && isPropertySignatureDeclaration(updated) && updated.type?.getStart(edited.source) === typeStart
            && updated.type.end === typeEnd) return;
        }
        throw new Error("--property-type must be a single valid TypeScript property type.");
      },
    };
  });
  return { ...report, operation: "edit-interface-property", symbolId, property, propertyType };
}
