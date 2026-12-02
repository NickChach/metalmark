import type { Node } from "typescript/ast";
import {
  isArrowFunction, isFunctionDeclaration, isFunctionExpression, isMethodDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { sourceLocation, unwrapExpression } from "./typescript-ast.ts";
import type { SourceDeclarations, TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";
import type { InferredSymbolType } from "./typescript-inferred-types.ts";
import { collectExplicitTypeReferences } from "./typescript-type-references.ts";
import { inferredTypeTargetIds, resolveTypeTargets } from "./typescript-type-targets.ts";

function inferredReturnType(node: Node, checker: Checker): Type | undefined {
  if (isVariableDeclaration(node) && !node.type && node.initializer) {
    node = unwrapExpression(node.initializer);
  }
  if ((isFunctionDeclaration(node) || isMethodDeclaration(node) || isArrowFunction(node) || isFunctionExpression(node))
    && node.body && !node.type) {
    return checker.getSignatureFromDeclaration(node).getReturnType();
  }
}

function addInferredTypeRelationships(
  { file, declarations }: SourceDeclarations,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  inferredTypes: ReadonlyMap<TopLevelSymbol, InferredSymbolType>,
  relationships: DependencyRelationship[],
): void {
  for (const [node, symbols] of declarations) {
    const returnType = inferredReturnType(node, checker);
    const returnTargets = returnType && inferredTypeTargetIds(returnType, checker, index);
    for (const symbol of symbols) {
      const { id: from, line, column } = symbol;
      const valueType = symbol.kind === "variable" || symbol.kind === "property"
        ? inferredTypes.get(symbol)?.type
        : undefined;
      const targets = valueType ? inferredTypeTargetIds(valueType, checker, index) : returnTargets;
      if (!targets) continue;
      if (valueType && returnTargets) {
        for (const to of returnTargets) targets.add(to);
      }
      for (const to of targets) {
        relationships.push({ from, kind: "TYPE_DEPENDS_ON", to, evidence: { file, line, column } });
      }
    }
  }
}

function addExplicitTypeRelationships(
  sourceDeclarations: SourceDeclarations,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  relationships: DependencyRelationship[],
): void {
  const { source, file } = sourceDeclarations;
  const references = collectExplicitTypeReferences(sourceDeclarations);
  if (!references.length) return;

  const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
  for (const [position, { name, fromIds, kind, classBase, typeQuery }] of references.entries()) {
    const toIds = new Set<string>();
    for (const target of resolveTypeTargets(bindings[position], checker, index, typeQuery)) {
      if (classBase && target.kind !== "class") continue;
      if (kind !== "TYPE_DEPENDS_ON" && (target.kind === "enum" || target.kind === "enum-member")) continue;
      toIds.add(target.id);
    }
    if (!toIds.size) continue;
    const evidence = { file, ...sourceLocation(source, name) };
    for (const from of fromIds) {
      for (const to of toIds) {
        relationships.push({ from, kind, to, evidence });
      }
    }
  }
}

export function collectTypeScriptTypeRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  inferredTypes: ReadonlyMap<TopLevelSymbol, InferredSymbolType>,
): DependencyRelationship[] {
  const relationships: DependencyRelationship[] = [];
  for (const source of index.sourceFiles()) {
    addInferredTypeRelationships(source, checker, index, inferredTypes, relationships);
    addExplicitTypeRelationships(source, checker, index, relationships);
  }
  return relationships;
}
