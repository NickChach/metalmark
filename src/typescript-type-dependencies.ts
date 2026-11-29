import {
  SyntaxKind, type EntityName, type Expression, type Identifier, type Node, type StringLiteralLikeNode,
} from "typescript/ast";
import {
  isArrowFunction, isFunctionDeclaration, isFunctionExpression, isHeritageClause, isIdentifier, isImportTypeNode,
  isMethodDeclaration, isQualifiedName, isStringLiteralLikeNode,
  isTypeQueryNode, isTypeReferenceNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { sourceLocation, staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
import type { SourceDeclarations, TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";
import type { InferredSymbolType } from "./typescript-inferred-types.ts";
import { inferredTypeTargetIds, resolveTypeTargets, type VariableTargets } from "./typescript-type-targets.ts";

type TypeRelationshipKind = "EXTENDS" | "IMPLEMENTS" | "TYPE_DEPENDS_ON";

interface TypeReference {
  name: Identifier | StringLiteralLikeNode;
  fromIds: readonly string[];
  kind: TypeRelationshipKind;
  classBase?: boolean;
  variableTargets?: VariableTargets;
}

function lastIdentifier(name: EntityName | undefined): Identifier | undefined {
  if (name && isQualifiedName(name)) return isIdentifier(name.right) ? name.right : undefined;
  return name;
}

function baseClassName(expression: Expression): TypeReference["name"] | undefined {
  expression = unwrapExpression(expression);
  if (isIdentifier(expression)) return expression;
  const name = staticMemberAccess(expression)?.name;
  if (name && (isIdentifier(name) || isStringLiteralLikeNode(name))) return name;
}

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
  { source, file, declarations }: SourceDeclarations,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  relationships: DependencyRelationship[],
): void {
  const references: TypeReference[] = [];
  for (const [node, symbols] of declarations) {
    const symbolKind = symbols[0].kind;
    if (symbolKind === "enum-member" || symbolKind === "method" || symbolKind === "property") continue;
    const fromIds = symbols.map(({ id }) => id);

    walkTypeScriptNodes([node], child => {
      if (isHeritageClause(child) && child.parent === node) {
        const kind = child.token === SyntaxKind.ExtendsKeyword ? "EXTENDS" : "IMPLEMENTS";
        const classBase = symbolKind === "class" && kind === "EXTENDS";
        const children: Node[] = [];
        for (const base of child.types) {
          const name = isTypeReferenceNode(base) ? lastIdentifier(base.typeName) : baseClassName(base.expression);
          if (name) references.push({ name, fromIds, kind, classBase });
          base.forEachChild(node => { children.push(node); });
        }
        return children;
      }
      if (isTypeQueryNode(child) || (isImportTypeNode(child) && child.isTypeOf)) {
        let qualifier = isTypeQueryNode(child) ? child.exprName : child.qualifier;
        let variableTargets: VariableTargets = "include";
        while (qualifier) {
          const name = lastIdentifier(qualifier);
          if (name) references.push({ name, fromIds, kind: "TYPE_DEPENDS_ON", variableTargets });
          if (!isQualifiedName(qualifier)) break;
          qualifier = qualifier.left;
          variableTargets = "only";
        }
      } else {
        const name = isTypeReferenceNode(child) ? lastIdentifier(child.typeName)
          : isImportTypeNode(child) ? lastIdentifier(child.qualifier) : undefined;
        if (name) references.push({ name, fromIds, kind: "TYPE_DEPENDS_ON" });
      }
    });
  }
  if (!references.length) return;

  const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
  for (const [position, { name, fromIds, kind, classBase, variableTargets }] of references.entries()) {
    const toIds = new Set<string>();
    for (const target of resolveTypeTargets(bindings[position], checker, index, variableTargets)) {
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
