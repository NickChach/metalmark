import { isImportDeclaration } from "typescript/ast/is";
import { type ExperimentInput, runSourceTransformation } from "../engine/run-transformation.ts";
import { findProjectSource } from "../transformation-targets.ts";

export function removeTypeScriptImport(configFile: ExperimentInput, location: string) {
  const match = /^(.*):(\d+):(\d+)$/u.exec(location);
  const line = Number(match?.[2]);
  const column = Number(match?.[3]);
  if (!match?.[1] || !Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) {
    throw new Error("--remove-import requires a file, line, and column in the form <file>:<line>:<column>.");
  }

  const result = runSourceTransformation(configFile, context => {
    const source = findProjectSource(context, match[1]);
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
  return { ...result, transformation: { kind: "remove-import", location } as const };
}
