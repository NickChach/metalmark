import { isFunctionDeclaration, isIdentifier, isStringLiteralLikeNode } from "typescript/ast/is";
import { isIdentifierText } from "typescript/ast/scanner";
import { walkTypeScriptNodes } from "../../../analysis/syntax/typescript-ast.ts";
import { resolvesToDeclaration } from "../../../analysis/syntax/typescript-bindings.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import { runSourceTransformation, type TransformationMode } from "../engine/run-transformation.ts";
import type { SourceEdit } from "../engine/source-edits.ts";
import { findFunction } from "../transformation-targets.ts";
import { assignmentProperties, renameBinding, renameSites, type RenameSite } from "./rename-sites.ts";

export function renameTypeScriptFunction(
  configFile: ProjectInput, symbolId: string, newName: string, mode: TransformationMode,
) {
  if (!isIdentifierText(newName)) throw new Error("--rename requires a valid TypeScript identifier.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    if (!node.name) throw new Error("Rename requires a named function declaration.");

    const oldName = node.name.text;
    const declarationPath = source.fileName;
    const declarationOffset = node.name.getStart(source);
    const declarationEdit = { source, start: declarationOffset, end: node.name.end, replacement: newName };
    if (oldName === newName) return { edits: [] };

    const edits: SourceEdit[] = [];
    const expected = new Map<string, RenameSite[]>();
    const { program, checker } = context.project;
    if (mode === "isolated") {
      edits.push(declarationEdit);
    } else {
      for (const path of context.sourceFiles) {
        const file = program.getSourceFile(path);
        if (!file) continue;
        const sites = renameSites(file, checker, node, oldName, newName);
        if (path === declarationPath && !sites.some(site => site.offset === declarationOffset && site.replacement !== undefined)) {
          sites.push({
            offset: declarationOffset,
            length: declarationEdit.end - declarationOffset,
            replacement: newName,
            preserveDiagnosticStart: true,
            resolvesToTarget: true,
          });
        }
        for (const { offset, length, replacement, preserveDiagnosticStart } of sites) {
          if (replacement === undefined) continue;
          edits.push({ source: file, start: offset, end: offset + length, replacement, preserveDiagnosticStart });
        }
        if (sites.length) expected.set(path, sites);
      }
    }

    return {
      edits,
      validate({ project: { program, checker } }, offsetsForFile) {
        const newDeclarationOffset = offsetsForFile(declarationPath)(declarationOffset);
        const file = program.getSourceFile(declarationPath);
        const renamed = file?.statements.find(statement => isFunctionDeclaration(statement)
          && statement.name?.getStart(file) === newDeclarationOffset && statement.name.text === newName);
        if (!renamed || program.getSyntacticDiagnostics(declarationPath).some(({ pos }) =>
          pos >= newDeclarationOffset && pos <= newDeclarationOffset + newName.length
        )) throw new Error("--rename must produce a valid function declaration.");

        for (const [path, sites] of expected) {
          const updated = program.getSourceFile(path);
          if (!updated) throw new Error(`The edited project could not load ${path}.`);
          const mapOffset = offsetsForFile(path);
          const assignments = assignmentProperties(updated);
          const remaining = new Map(sites.map(({ offset, referenceOffset = 0, resolvesToTarget }) =>
            [mapOffset(offset) + referenceOffset, resolvesToTarget]));
          walkTypeScriptNodes(updated.statements, candidate => {
            if (!isIdentifier(candidate) && !isStringLiteralLikeNode(candidate)) return;
            const offset = candidate.getStart(updated);
            const shouldResolve = remaining.get(offset);
            if (shouldResolve === undefined) return;

            const { binding } = renameBinding(checker, candidate, assignments, renamed);
            if (shouldResolve !== resolvesToDeclaration(checker, binding, renamed)
              || (shouldResolve && binding?.declarations.filter(handle => handle.resolve()).length !== 1)) {
              throw new Error(`Renaming to "${newName}" changes or conflicts with a binding in ${path}.`);
            }
            remaining.delete(offset);
          });
          if (remaining.size) throw new Error(`Renaming to "${newName}" changes a reference in ${path}.`);
        }
      },
    };
  });

  return { ...report, operation: "rename", symbolId, newName, mode };
}
