import {
  SyntaxKind, type EntityName, type Expression, type Identifier, type Node, type StringLiteralLikeNode,
} from "typescript/ast";
import {
  isElementAccessExpression, isHeritageClause, isIdentifier, isImportTypeNode, isParenthesizedExpression,
  isPropertyAccessExpression, isQualifiedName, isStringLiteralLikeNode, isTypeReferenceNode,
} from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import {
  resolveIndexedDeclaration, type TopLevelSymbol, type TypeScriptDeclarationIndex,
} from "./typescript-declarations.ts";

type TypeRelationshipKind = "EXTENDS" | "IMPLEMENTS" | "TYPE_DEPENDS_ON";

interface TypeReference {
  name: Identifier | StringLiteralLikeNode;
  fromIds: readonly string[];
  kind: TypeRelationshipKind;
  classBase?: boolean;
}

function lastIdentifier(name: EntityName | undefined): Identifier | undefined {
  if (name && isQualifiedName(name)) return isIdentifier(name.right) ? name.right : undefined;
  return name;
}

function referencedTypeName(node: Node): Identifier | undefined {
  if (isTypeReferenceNode(node)) return lastIdentifier(node.typeName);
  if (isImportTypeNode(node) && !node.isTypeOf) return lastIdentifier(node.qualifier);
}

function baseClassName(expression: Expression): TypeReference["name"] | undefined {
  while (isParenthesizedExpression(expression)) {
    expression = expression.expression;
  }
  if (isPropertyAccessExpression(expression) && isIdentifier(expression.name)) return expression.name;
  if (isElementAccessExpression(expression) && isStringLiteralLikeNode(expression.argumentExpression)) {
    return expression.argumentExpression;
  }
  if (isIdentifier(expression)) return expression;
}

function* resolveTypeTargets(
  binding: Symbol | undefined,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): Iterable<TopLevelSymbol> {
  if (!binding) return;
  const target = binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding;

  for (const handle of target.declarations) {
    const declaration = resolveIndexedDeclaration(index, handle);
    if (!declaration) continue;
    const { node, symbols: [symbol], declarations } = declaration;
    switch (symbol.kind) {
      case "class":
      case "enum":
      case "interface":
      case "type-alias":
        yield symbol;
        break;
      case "enum-member":
        yield symbol;
        if (node.parent) yield* declarations.get(node.parent) ?? [];
        break;
    }
  }
}

export function collectTypeScriptTypeRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): DependencyRelationship[] {
  const relationships: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.files.values()) {
    const references: TypeReference[] = [];

    for (const [node, symbols] of declarations) {
      const symbolKind = symbols[0].kind;
      if (symbolKind === "enum-member") continue;
      const fromIds = symbols.map(({ id }) => id);

      const visit = (child: Node): void => {
        if (isHeritageClause(child) && child.parent === node) {
          const kind = child.token === SyntaxKind.ExtendsKeyword ? "EXTENDS" : "IMPLEMENTS";
          const classBase = symbolKind === "class" && kind === "EXTENDS";
          for (const base of child.types) {
            const name = isTypeReferenceNode(base) ? lastIdentifier(base.typeName) : baseClassName(base.expression);
            if (name) references.push({ name, fromIds, kind, classBase });
            base.forEachChild(visit);
          }
          return;
        }
        const name = referencedTypeName(child);
        if (name) references.push({ name, fromIds, kind: "TYPE_DEPENDS_ON" });
        child.forEachChild(visit);
      };
      visit(node);
    }
    if (!references.length) continue;

    const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
    for (const [position, { name, fromIds, kind, classBase }] of references.entries()) {
      const toIds = new Set<string>();
      for (const target of resolveTypeTargets(bindings[position], checker, index)) {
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
