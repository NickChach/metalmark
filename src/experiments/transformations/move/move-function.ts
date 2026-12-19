import { realpathSync } from "node:fs";
import { ScriptKind, SyntaxKind } from "typescript/ast";
import { isExternalModule } from "typescript/ast/utils";
import type { ProjectInput } from "../../../project/project-input.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { runSourceTransformation, type TransformationMode } from "../engine/run-transformation.ts";
import type { SourceEdit } from "../engine/source-edits.ts";
import { findFunction, findProjectSource } from "../transformation-targets.ts";
import { planCoordinatedMove } from "./coordinated-move.ts";

function findDestination(context: TypeScriptProjectContext, file: string) {
  const destination = findProjectSource(context, file);
  if (!destination || destination.isDeclarationFile
    || (destination.scriptKind !== ScriptKind.TS && destination.scriptKind !== ScriptKind.TSX)
    || !isExternalModule(destination)) {
    throw new Error("--move-to requires an existing TypeScript module in the selected project.");
  }
  return destination;
}

export function moveTypeScriptFunction(
  configFile: ProjectInput, symbolId: string, destinationFile: string, mode: TransformationMode,
) {
  if (!destinationFile.trim()) throw new Error("--move-to requires a destination file.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    if (!node.name || !node.body || !isExternalModule(source)
      || !node.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)
      || node.modifiers.some(({ kind }) => kind === SyntaxKind.DefaultKeyword)) {
      throw new Error("Move requires a named function with a body and a direct named export.");
    }
    const destination = findDestination(context, destinationFile);
    if (realpathSync.native(source.fileName) === realpathSync.native(destination.fileName)) {
      throw new Error("Choose a destination different from the original module.");
    }

    const coordinated = mode === "coordinated"
      ? planCoordinatedMove(context, source, destination, node, node.name.text)
      : undefined;
    const edits: SourceEdit[] = coordinated?.edits ?? [];
    const dependencyImports = coordinated?.imports ?? [];

    // Separate the insertion even when the last statement has no terminator or ends in a line comment.
    const start = node.getStart(source, true);
    const text = source.text.slice(start, node.end);
    const prefix = "\n\n" + (dependencyImports.length ? dependencyImports.join("\n") + "\n\n" : "");
    const insertion = destination.text.length;
    edits.push(
      { source, start, end: node.end, replacement: coordinated?.forwarding ?? "" },
      { source: destination, start: insertion, end: insertion, replacement: prefix + text + "\n" },
    );
    if (!coordinated) return { edits };

    const destinationPath = destination.fileName;
    const declarationOffset = prefix.length + node.getStart(source) - start;
    return {
      edits,
      validate(context, offsetsForFile) {
        const insertionStart = offsetsForFile(destinationPath)(insertion);
        const declarationStart = insertionStart + declarationOffset;
        coordinated.validate(context, declarationStart);
      },
    };
  });

  return { ...report, operation: "move", symbolId, destination: destinationFile, mode };
}
