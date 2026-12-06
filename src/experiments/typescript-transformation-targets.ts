import { ScriptKind, type Identifier, type Node } from "typescript/ast";
import { isFunctionDeclaration, isInterfaceDeclaration } from "typescript/ast/is";
import { indexTypeScriptDeclarations } from "../analysis/symbols/typescript-declaration-index.ts";
import { UnknownSymbolIdError } from "../graph/dependency-traversal.ts";
import type { TypeScriptProjectContext } from "../project/typescript-project.ts";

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
      if (!node || !matches(node)) continue;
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
