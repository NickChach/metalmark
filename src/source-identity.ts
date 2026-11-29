import { relative, sep } from "node:path";

export interface FileNode {
  id: string;
  kind: "file";
  name: string;
  file: string;
}

export function relativeSourcePath(rootDirectory: string, filePath: string): string {
  return relative(rootDirectory, filePath).split(sep).join("/") || ".";
}

export function escapeIdComponent(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("#", "%23");
}

export function fileNode(file: string): FileNode {
  return { id: `file:${escapeIdComponent(file)}`, kind: "file", name: file, file };
}

/** Use the same repository root for every project contributing to a graph. */
export function getSymbolIdentity(rootDirectory: string, declaration: { kind: string; file: string; name: string }) {
  const { kind, name } = declaration;
  const file = relativeSourcePath(rootDirectory, declaration.file);
  return { id: `${kind}:${escapeIdComponent(file)}#${escapeIdComponent(name)}`, file };
}
