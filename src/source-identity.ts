import { relative, sep } from "node:path";

export function relativeSourcePath(rootDirectory: string, filePath: string): string {
  return relative(rootDirectory, filePath).split(sep).join("/") || ".";
}

export function escapeIdComponent(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("#", "%23");
}

/** Use the same repository root for every project contributing to a graph. */
export function getSymbolIdentity(rootDirectory: string, declaration: { kind: string; file: string; name: string }) {
  const { kind, name } = declaration;
  const file = relativeSourcePath(rootDirectory, declaration.file);
  return { id: `${kind}:${escapeIdComponent(file)}#${escapeIdComponent(name)}`, file };
}
