import { dirname, resolve } from "node:path";
import { ScriptKind, type Identifier, type Node, type SourceFile, type SyntaxKind } from "typescript/ast";
import { isFunctionDeclaration, isInterfaceDeclaration } from "typescript/ast/is";
import type { Program } from "typescript/sync";
import { indexTypeScriptDeclarations } from "../../analysis/symbols/typescript-declaration-index.ts";
import { UnknownSymbolIdError } from "../../graph/dependency-traversal.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { SourceEdit } from "./engine/source-edits.ts";

export function findProjectSource({ configPath, sourceFiles, project }: TypeScriptProjectContext, file: string) {
  const path = resolve(dirname(configPath), file);
  if (sourceFiles.includes(path)) return project.program.getSourceFile(path);
}

function findDeclaration<T extends Node & { name?: Identifier }>(
  context: TypeScriptProjectContext,
  symbolId: string,
  kind: "function" | "interface",
  matches: (node: Node) => node is T,
) {
  const index = indexTypeScriptDeclarations(context);
  const target = index.symbols.find(({ id }) => id === symbolId);
  if (!target) throw new UnknownSymbolIdError(symbolId);
  if (target.kind === kind) {
    for (const { source, file, symbolDeclarations } of index.sourceFiles()) {
      if (file !== target.file) continue;
      const declarations = symbolDeclarations.filter(({ symbol }) => symbol.id === symbolId);
      const node = declarations[0]?.node;
      if (!node || node.parent !== source || !matches(node)) continue;
      if (source.scriptKind !== ScriptKind.TS && source.scriptKind !== ScriptKind.TSX) break;

      const binding = node.name && context.project.checker.getSymbolAtLocation(node.name);
      if (declarations.length > 1 || binding?.declarations.some(handle => {
        const declaration = handle.resolve();
        return declaration && matches(declaration) && declaration !== node;
      })) {
        throw new Error(`This experiment requires a ${kind} with a single declaration.`);
      }
      return { source, node };
    }
  }
  throw new Error(`--symbol must identify a top-level TypeScript ${kind} declaration.`);
}

export function findFunction(context: TypeScriptProjectContext, symbolId: string) {
  return findDeclaration(context, symbolId, "function", isFunctionDeclaration);
}

export function findInterface(context: TypeScriptProjectContext, symbolId: string) {
  return findDeclaration(context, symbolId, "interface", isInterfaceDeclaration);
}

interface TextSpan {
  start: number;
  end: number;
}

/** Capture the bounds after a single edit within the declaration, before the baseline is disposed. */
export function editedDeclarationSpan(node: Node, { source, start, end, replacement }: SourceEdit) {
  return { path: source.fileName, start: node.getStart(source), end: node.end + replacement.length - (end - start) };
}

export function findEditedDeclaration<T extends Node>(
  program: Program,
  { path, start, end }: TextSpan & { path: string },
  fragment: TextSpan,
  matches: (node: Node) => node is T,
) {
  const source = program.getSourceFile(path);
  if (!source) return;
  const declaration = source.statements.find(node => node.getStart(source) === start);
  if (!declaration || !matches(declaration) || declaration.end !== end) return;
  if (program.getSyntacticDiagnostics(path).some(({ pos }) => pos >= fragment.start && pos <= fragment.end)) return;
  return { source, declaration };
}

export function token(node: Node, source: SourceFile, kind: SyntaxKind) {
  return node.getChildren(source).find(child => child.kind === kind);
}
