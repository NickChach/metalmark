import {
  SyntaxKind, type EntityName, type Expression, type Identifier, type Node, type StringLiteralLikeNode,
} from "typescript/ast";
import {
  isArrowFunction, isFunctionDeclaration, isFunctionExpression, isHeritageClause, isIdentifier, isImportTypeNode,
  isMethodDeclaration, isObjectLiteralExpression, isQualifiedName, isStringLiteralLikeNode, isTypeLiteralNode,
  isTypeQueryNode, isTypeReferenceNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Symbol, Type } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
import { resolveAlias } from "./typescript-bindings.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declarations.ts";

type TypeRelationshipKind = "EXTENDS" | "IMPLEMENTS" | "TYPE_DEPENDS_ON";
type VariableTargets = "include" | "only";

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

function* resolveTypeTargets(
  binding: Symbol | undefined,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
  variableTargets: VariableTargets | undefined,
): Iterable<TopLevelSymbol> {
  const target = resolveAlias(checker, binding);
  if (!target) return;

  for (const handle of target.declarations) {
    if (variableTargets) {
      const variable = index.resolveVariable(handle);
      if (variable) yield variable;
      if (variable || variableTargets === "only") continue;
    }
    const declaration = index.resolveDeclaration(handle);
    if (!declaration) continue;
    const { symbol, enumOwner } = declaration;
    switch (symbol.kind) {
      case "class":
      case "enum":
      case "interface":
      case "type-alias":
        yield symbol;
        break;
      case "enum-member":
        yield symbol;
        if (enumOwner) yield enumOwner;
        break;
    }
  }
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

function inferredTypeTargetIds(type: Type, checker: Checker, index: TypeScriptDeclarationIndex): Set<string> {
  const targets = new Set<string>();
  const visited = new Set<number>();
  const pending = [type];

  for (let current = pending.pop(); current; current = pending.pop()) {
    if (visited.has(current.id) || current.isErrorType()) continue;
    visited.add(current.id);

    const aliasedTargets = [...resolveTypeTargets(current.getAliasSymbol(), checker, index, undefined)];
    for (const target of aliasedTargets) targets.add(target.id);
    for (const argument of current.getAliasTypeArguments()) pending.push(argument);
    if (aliasedTargets.length) continue;

    const binding = current.getSymbol();
    const namedTargets = [...resolveTypeTargets(binding, checker, index, undefined)];
    for (const target of namedTargets) targets.add(target.id);

    if (current.isTypeReference()) {
      for (const argument of checker.getTypeArguments(current)) pending.push(argument);
    } else if (!namedTargets.length && (current.isUnionType() || current.isIntersectionType())) {
      for (const member of current.getTypes()) pending.push(member);
    } else if (binding?.declarations.some(handle => isObjectLiteralExpression.Handle(handle) || isTypeLiteralNode.Handle(handle))) {
      // Widened object literals retain their declaration even after losing the object-literal flag.
      for (const property of current.getProperties()) pending.push(checker.getTypeOfSymbol(property));
    }
  }
  return targets;
}

export function collectTypeScriptTypeRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): DependencyRelationship[] {
  const relationships: DependencyRelationship[] = [];

  for (const { source, file, declarations, inferredValueTypes } of index.sourceFiles()) {
    const references: TypeReference[] = [];

    for (const [node, symbols] of declarations) {
      const returnType = inferredReturnType(node, checker);
      const returnTargets = returnType && inferredTypeTargetIds(returnType, checker, index);
      for (const symbol of symbols) {
        const { id: from, line, column } = symbol;
        const valueType = inferredValueTypes.get(symbol);
        const targets = valueType ? inferredTypeTargetIds(valueType, checker, index) : returnTargets;
        if (!targets) continue;
        if (valueType && returnTargets) {
          for (const to of returnTargets) targets.add(to);
        }
        for (const to of targets) {
          relationships.push({ from, kind: "TYPE_DEPENDS_ON", to, evidence: { file, line, column } });
        }
      }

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
    if (!references.length) continue;

    const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
    for (const [position, { name, fromIds, kind, classBase, variableTargets }] of references.entries()) {
      const toIds = new Set<string>();
      for (const target of resolveTypeTargets(bindings[position], checker, index, variableTargets)) {
        if (classBase && target.kind !== "class") continue;
        if (kind !== "TYPE_DEPENDS_ON" && (target.kind === "enum" || target.kind === "enum-member")) continue;
        toIds.add(target.id);
      }
      if (!toIds.size) continue;
      const { line, character } = source.getLineAndCharacterOfPosition(name.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const from of fromIds) {
        for (const to of toIds) {
          relationships.push({ from, kind, to, evidence });
        }
      }
    }
  }
  return relationships;
}
