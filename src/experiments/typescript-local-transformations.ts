import { dirname, resolve } from "node:path";
import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";
import { isFunctionDeclaration, isImportDeclaration, isInterfaceDeclaration, isPropertySignatureDeclaration } from "typescript/ast/is";
import { staticPropertyName } from "../analysis/syntax/typescript-ast.ts";
import { runSourceTransformation } from "./typescript-source-edits.ts";
import { findFunction, findInterface } from "./typescript-transformation-targets.ts";

function token(node: Node, source: SourceFile, kind: SyntaxKind) {
  return node.getChildren(source).find(child => child.kind === kind);
}

export function deleteTypeScriptFunction(configFile: string, symbolId: string) {
  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    return { edits: [{ source, start: node.getStart(source, true), end: node.end, replacement: "" }] };
  });
  return { ...report, operation: "delete-function", symbolId };
}

export function replaceTypeScriptParameters(configFile: string, symbolId: string, parameters: string) {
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
        const edited = program.getSourceFile(path);
        const declaration = edited?.statements.find(node => node.getStart(edited) === declarationStart);
        if (!edited || !declaration || !isFunctionDeclaration(declaration) || declaration.end !== declarationEnd
          || token(declaration, edited, SyntaxKind.CloseParenToken)?.getStart(edited) !== replacementEnd
          || program.getSyntacticDiagnostics(path).some(({ pos }) => pos >= start && pos <= replacementEnd)) {
          throw new Error("--parameters must be a TypeScript parameter list without the enclosing parentheses.");
        }
      },
    };
  });
  return { ...report, operation: "replace-parameters", symbolId, parameters };
}

export function editTypeScriptInterfaceProperty(configFile: string, symbolId: string, property: string, propertyType: string) {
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
        const edited = program.getSourceFile(path);
        const declaration = edited?.statements.find(node => node.getStart(edited) === declarationStart);
        if (edited && declaration && isInterfaceDeclaration(declaration)
          && declaration.end === declarationEnd && declaration.members.length === memberCount) {
          const updated = declaration.members.find(member => "name" in member && staticPropertyName(member.name as Node)?.key === property);
          if (updated && isPropertySignatureDeclaration(updated) && updated.type?.getStart(edited) === typeStart
            && updated.type.end === typeEnd
            && !program.getSyntacticDiagnostics(path).some(({ pos }) => pos >= typeStart && pos <= typeEnd)) return;
        }
        throw new Error("--property-type must be a single valid TypeScript property type.");
      },
    };
  });
  return { ...report, operation: "edit-interface-property", symbolId, property, propertyType };
}

export function removeTypeScriptImport(configFile: string, location: string) {
  const match = /^(.*):(\d+):(\d+)$/u.exec(location);
  const line = Number(match?.[2]);
  const column = Number(match?.[3]);
  if (!match?.[1] || !Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) {
    throw new Error("--remove-import requires a file, line, and column in the form <file>:<line>:<column>.");
  }

  const report = runSourceTransformation(configFile, context => {
    const path = resolve(dirname(context.configPath), match[1]);
    const source = context.sourceFiles.includes(path) ? context.project.program.getSourceFile(path) : undefined;
    if (source) {
      for (const node of source.statements) {
        if (!isImportDeclaration(node)) continue;
        const start = node.getStart(source);
        const position = source.getLineAndCharacterOfPosition(start);
        if (position.line + 1 === line && position.character + 1 === column) {
          return { edits: [{ source, start, end: node.end, replacement: "" }] };
        }
      }
    }
    throw new Error(`No static import starts at ${location} in the selected TypeScript project.`);
  });
  return { ...report, operation: "remove-import", location };
}
