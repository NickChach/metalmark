import type { Node } from "typescript/ast";
import {
  isArrowFunction, isDefaultKeyword, isFunctionDeclaration, isFunctionExpression, isMethodDeclaration, isParameterDeclaration, isPropertyAssignment, isPropertyDeclaration,
  isShorthandPropertyAssignment, isVariableDeclaration,
} from "typescript/ast/is";
import { TypeFormatFlags, type Checker, type Type } from "typescript/sync";
import { inferredTypeTargetIds } from "../relationships/types/typescript-type-targets.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";

export interface InferredSymbolType {
  type: Type;
  declaration: Node;
}

export type ReportedSymbol = TopLevelSymbol & { inferredType?: string };

export function isValueTypeDependencySource({ kind }: TopLevelSymbol): boolean {
  return kind === "variable" || kind === "property";
}

function hasInferredType(node: Node): boolean {
  if (isVariableDeclaration(node) || isPropertyDeclaration(node) || isParameterDeclaration(node)) return !node.type;
  if (isFunctionDeclaration(node) || isMethodDeclaration(node) || isArrowFunction(node) || isFunctionExpression(node)) return !!node.body && !node.type;
  return isPropertyAssignment(node) || isShorthandPropertyAssignment(node);
}

export function collectInferredSymbolTypes(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  includeSymbol: (symbol: TopLevelSymbol) => boolean = () => true,
): ReadonlyMap<TopLevelSymbol, InferredSymbolType> {
  const inferredTypes = new Map<TopLevelSymbol, InferredSymbolType>();
  for (const { symbolDeclarations } of index.sourceFiles()) {
    const candidates = symbolDeclarations.filter(({ node, symbol }) =>
      !index.generatedIds.has(symbol.id) && includeSymbol(symbol) && hasInferredType(node));
    if (!candidates.length) continue;
    const types = checker.getTypeAtLocation(candidates.map(({ node, nameNode }) => isDefaultKeyword(nameNode) ? node : nameNode));
    for (const [position, { symbol, node }] of candidates.entries()) {
      const type = types[position];
      if (!type.isErrorType()) inferredTypes.set(symbol, { type, declaration: node });
    }
  }
  return inferredTypes;
}

/** The printer can expose compiler-only types through a native consumer, even
 * with a fully authored initializer. A matching spelling alone proves nothing. */
export function reportedType(checker: Checker, index: TypeScriptDeclarationIndex, type: Type, declaration: Node) {
  const text = checker.typeToString(type, declaration, TypeFormatFlags.NoTruncation);
  if (!index.generatedNames.size) return text;
  for (const [name] of text.matchAll(/[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu)) {
    if (!index.generatedNames.has(name)) continue;
    let generatedMember = false;
    const targets = inferredTypeTargetIds(type, checker, index, (name, declarations) => {
      if (index.generatedNames.has(name) && text.includes(name) && index.isGeneratedTypeMember(declarations)) generatedMember = true;
    });
    if (generatedMember) return;
    for (const id of targets) if (index.generatedIds.has(id)) return;
    break;
  }
  return text;
}

export function formatInferredSymbolTypes(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  inferredTypes: ReadonlyMap<TopLevelSymbol, InferredSymbolType>,
): ReportedSymbol[] {
  return index.symbols.map(symbol => {
    const inferred = inferredTypes.get(symbol);
    if (!inferred) return symbol;
    const inferredType = reportedType(checker, index, inferred.type, inferred.declaration);
    return inferredType === undefined ? symbol : { ...symbol, inferredType };
  });
}
