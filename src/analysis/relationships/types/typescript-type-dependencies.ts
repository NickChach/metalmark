import type { Node } from "typescript/ast";
import {
  isArrowFunction, isFunctionDeclaration, isFunctionExpression, isGetAccessorDeclaration, isMethodDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../../graph/source-identity.ts";
import { sourceLocation, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { findLiteralMemberBinding } from "../../syntax/typescript-bindings.ts";
import type { SourceDeclarations, TopLevelSymbol, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { isValueTypeDependencySource, type InferredSymbolType } from "../../symbols/typescript-inferred-types.ts";
import { collectExplicitTypeReferences } from "./typescript-type-references.ts";
import { inferredTypeTargetIds, resolveTypeTargets } from "./typescript-type-targets.ts";

function inferredReturnType(node: Node, checker: Checker): Type | undefined {
  if (isVariableDeclaration(node) && !node.type && node.initializer) {
    node = unwrapExpression(node.initializer);
  }
  if ((isFunctionDeclaration(node) || isMethodDeclaration(node) || isGetAccessorDeclaration(node)
    || isArrowFunction(node) || isFunctionExpression(node))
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
      const valueType = isValueTypeDependencySource(symbol) ? inferredTypes.get(symbol)?.type : undefined;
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
  const { references, indexedAccesses } = collectExplicitTypeReferences(sourceDeclarations);

  const bindings = references.length ? checker.getSymbolAtLocation(references.map(({ name }) => name)) : [];
  for (const [position, { name, fromIds, kind, classBase, typeQuery, member }] of references.entries()) {
    const binding = bindings[position] ?? (member && findLiteralMemberBinding(checker, member));
    const toIds = new Set<string>();
    for (const target of resolveTypeTargets(binding, checker, index, typeQuery)) {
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

  for (const { node, fromIds } of indexedAccesses) {
    const indexType = checker.getTypeFromTypeNode(node.indexType);
    const keys = indexType.isUnionType() ? indexType.getTypes() : [indexType];
    const objectType = checker.getTypeFromTypeNode(node.objectType);
    const evidence = { file, ...sourceLocation(source, node.indexType) };
    for (const key of keys) {
      if (!key.isStringLiteralType() && !key.isNumberLiteralType()) continue;
      const binding = checker.getPropertyOfType(objectType, String(key.value));
      const member = index.resolveMember(binding, "property") ?? index.resolveMember(binding, "method");
      if (!member) continue;
      for (const from of fromIds) {
        relationships.push({ from, kind: "TYPE_DEPENDS_ON", to: member.id, evidence });
      }
    }
  }
}

export function collectTypeScriptTypeRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  inferredTypes: ReadonlyMap<TopLevelSymbol, InferredSymbolType>,
) {
  const relationships: DependencyRelationship[] = [];
  const nodes: FileNode[] = [];
  for (const source of index.sourceFiles()) {
    const file = fileNode(source.file);
    const start = relationships.length;
    addInferredTypeRelationships(source, checker, index, inferredTypes, relationships);
    addExplicitTypeRelationships(source, checker, index, relationships);
    if (relationships.slice(start).some(({ from }) => from === file.id)) nodes.push(file);
  }
  return { nodes, relationships };
}
