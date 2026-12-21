import type { Node } from "typescript/ast";
import {
  isArrowFunction, isFunctionDeclaration, isFunctionExpression, isGetAccessorDeclaration, isMethodDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";
import { indexedBinding, literalKeys } from "../../syntax/typescript-indexed-access.ts";
import { fileRelationships, type EmitRelationship } from "../file-relationships.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { unwrapExpression } from "../../syntax/typescript-ast.ts";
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
  emit: EmitRelationship,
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
        emit({ from, kind: "TYPE_DEPENDS_ON", origin: "inferred", to, evidence: { file, line, column } });
      }
    }
  }
}

function addExplicitTypeRelationships(
  sourceDeclarations: SourceDeclarations,
  fileId: string,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  emit: EmitRelationship,
): void {
  const { source, file } = sourceDeclarations;
  const { references, indexedAccesses } = collectExplicitTypeReferences(sourceDeclarations, fileId);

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
    const evidence = { file, ...compilerLocation(source, name) };
    for (const from of fromIds) {
      for (const to of toIds) {
        emit({ from, kind, origin: "syntax", to, evidence });
      }
    }
  }

  for (const { node, fromIds } of indexedAccesses) {
    const indexType = checker.getTypeFromTypeNode(node.indexType);
    const objectType = checker.getTypeFromTypeNode(node.objectType);
    const evidence = { file, ...compilerLocation(source, node.indexType) };
    for (const key of literalKeys(indexType)) {
      const member = index.resolveIndexedMember(indexedBinding(checker, objectType, key));
      if (!member) continue;
      for (const from of fromIds) {
        emit({ from, kind: "TYPE_DEPENDS_ON", origin: "syntax", to: member.id, evidence });
      }
    }
  }
}

export function collectTypeScriptTypeRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  inferredTypes: ReadonlyMap<TopLevelSymbol, InferredSymbolType>,
) {
  const { nodes, relationships, forFile } = fileRelationships();
  for (const source of index.sourceFiles()) {
    const { ownerFile, emit } = forFile(source.file);
    addInferredTypeRelationships(source, checker, index, inferredTypes, emit);
    addExplicitTypeRelationships(source, ownerFile.id, checker, index, emit);
  }
  return { nodes, relationships };
}
