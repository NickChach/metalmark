import {
  SyntaxKind, type EntityName, type Expression, type Identifier, type Node, type StringLiteralLikeNode,
} from "typescript/ast";
import { isHeritageClause, isIdentifier, isImportTypeNode, isQualifiedName, isStringLiteralLikeNode, isTypeQueryNode, isTypeReferenceNode } from "typescript/ast/is";
import type { Checker, Symbol } from "typescript/sync";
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

export function collectTypeScriptTypeRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): DependencyRelationship[] {
  const relationships: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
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
