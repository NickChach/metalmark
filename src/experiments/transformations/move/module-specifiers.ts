import { dirname, relative, sep } from "node:path";
import type { SourceFile } from "typescript/ast";
import { ModuleKind, ModuleResolutionKind, type Program } from "typescript/sync";

export function relativeSpecifier(from: SourceFile, to: string) {
  const name = relative(dirname(from.fileName), to).split(sep).join("/");
  return name.startsWith("../") ? name : "./" + name;
}

export function moduleSpecifierForMove(program: Program, from: SourceFile, to: SourceFile, previous = "") {
  const file = to.fileName;
  const extension = /\.[cm]?tsx?$/u.exec(file)?.[0];
  const options = program.getCompilerOptions();
  const nodeEsm = program.getSourceFileMetadata(from.fileName)?.impliedNodeFormat === ModuleKind.ESNext
    && (options.moduleResolution === ModuleResolutionKind.NodeNext || options.moduleResolution === ModuleResolutionKind.Node16
      || options.module === ModuleKind.NodeNext || options.module === ModuleKind.Node16);
  if (!extension) throw new Error("The coordinated move requires a TypeScript destination.");
  let target: string = file;
  if (!/\.[cm]?tsx?$/u.test(previous)) {
    const emitted = extension === ".mts" ? ".mjs" : extension === ".cts" ? ".cjs" : ".js";
    const explicitExtension = extension === ".mts" || extension === ".cts" || nodeEsm || /\.[cm]?jsx?$/u.test(previous);
    target = file.slice(0, -extension.length) + (explicitExtension ? emitted : "");
  }
  return JSON.stringify(relativeSpecifier(from, target));
}
