import type { Node } from "typescript/ast";
import {
  isDefaultKeyword, isFunctionDeclaration, isMethodDeclaration, isParameterDeclaration, isPropertyAssignment, isPropertyDeclaration,
  isShorthandPropertyAssignment, isVariableDeclaration,
} from "typescript/ast/is";
import { TypeFormatFlags, type Checker, type Type } from "typescript/sync";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";

export interface InferredSymbolType {
  type: Type;
  declaration: Node;
}

export type ReportedSymbol = TopLevelSymbol & { inferredType?: string };

function hasInferredType(node: Node): boolean {
  if (isVariableDeclaration(node) || isPropertyDeclaration(node) || isParameterDeclaration(node)) return !node.type;
  if (isFunctionDeclaration(node) || isMethodDeclaration(node)) return !!node.body && !node.type;
  return isPropertyAssignment(node) || isShorthandPropertyAssignment(node);
}

export function collectInferredSymbolTypes(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): ReadonlyMap<TopLevelSymbol, InferredSymbolType> {
  const inferredTypes = new Map<TopLevelSymbol, InferredSymbolType>();
  for (const { symbolDeclarations } of index.sourceFiles()) {
    const candidates = symbolDeclarations.filter(({ node }) => hasInferredType(node));
    if (!candidates.length) continue;
    const types = checker.getTypeAtLocation(candidates.map(({ node, nameNode }) => isDefaultKeyword(nameNode) ? node : nameNode));
    for (const [position, { symbol, node }] of candidates.entries()) {
      const type = types[position];
      if (!type.isErrorType()) inferredTypes.set(symbol, { type, declaration: node });
    }
  }
  return inferredTypes;
}

export function formatInferredSymbolTypes(
  checker: Checker,
  symbols: readonly TopLevelSymbol[],
  inferredTypes: ReadonlyMap<TopLevelSymbol, InferredSymbolType>,
): ReportedSymbol[] {
  return symbols.map(symbol => {
    const inferred = inferredTypes.get(symbol);
    if (!inferred) return symbol;
    return {
      ...symbol,
      inferredType: checker.typeToString(inferred.type, inferred.declaration, TypeFormatFlags.NoTruncation),
    };
  });
}
