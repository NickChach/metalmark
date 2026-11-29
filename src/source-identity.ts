import { relative, sep } from "node:path";

export function relativeSourcePath(rootDirectory: string, filePath: string): string {
  return relative(rootDirectory, filePath).split(sep).join("/") || ".";
}

/** Use the same repository root for every project contributing to a graph. */
export function getSymbolIdentity(rootDirectory: string, declaration: { kind: string; file: string; name: string }) {
  const { kind, name } = declaration;
  const file = relativeSourcePath(rootDirectory, declaration.file);
  return { id: `${kind}:${file}#${name}`, file };
}
