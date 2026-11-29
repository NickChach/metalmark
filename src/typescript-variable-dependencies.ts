import { SyntaxKind, type Expression, type Node, type ShorthandPropertyAssignment } from "typescript/ast";
import {
  isAccessExpression, isArrayLiteralExpression, isAssignmentOperator, isBinaryExpression, isExpressionWithTypeArguments,
  isForInStatement, isForOfStatement, isHeritageClause, isIdentifier, isInterfaceDeclaration, isObjectLiteralExpression,
  isPostfixUnaryExpression, isPrefixUnaryExpression, isPropertyAssignment, isShorthandPropertyAssignment,
  isSpreadAssignment, isSpreadElement, isTypeAliasDeclaration, isTypeNode,
} from "typescript/ast/is";
import { type Checker, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { isExpressionWrapper, staticMemberAccess, walkTypeScriptNodes } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declarations.ts";

interface VariableReference {
  name: Node;
  expression: Node;
  owners: readonly TopLevelSymbol[];
  receiver?: Expression;
  shorthand?: ShorthandPropertyAssignment;
}

type VariableAccess = "READS" | "WRITES";

function accessKinds(expression: Node): readonly VariableAccess[] {
  for (let child = expression; child.parent; child = child.parent) {
    const parent = child.parent;
    if (isBinaryExpression(parent) && parent.left === child && isAssignmentOperator(parent.operatorToken.kind)) {
      return parent.operatorToken.kind === SyntaxKind.EqualsToken ? ["WRITES"] : ["READS", "WRITES"];
    }
    if ((isForInStatement(parent) || isForOfStatement(parent)) && parent.initializer === child) {
      return ["WRITES"];
    }
    if ((isPrefixUnaryExpression(parent) || isPostfixUnaryExpression(parent))
      && (parent.operator === SyntaxKind.PlusPlusToken || parent.operator === SyntaxKind.MinusMinusToken)) {
      return ["READS", "WRITES"];
    }

    // These nodes can enclose a target inside a destructuring assignment.
    if (isArrayLiteralExpression(parent) || isObjectLiteralExpression(parent)) continue;
    if (isPropertyAssignment(parent) && parent.initializer === child) continue;
    if ((isSpreadAssignment(parent) || isSpreadElement(parent) || isExpressionWrapper(parent))
      && parent.expression === child) {
      continue;
    }
    break;
  }
  return ["READS"];
}

export function collectTypeScriptVariableRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): DependencyRelationship[] {
  const relationships: DependencyRelationship[] = [];
  for (const { source, file, declarations } of index.sourceFiles()) {
    const references: VariableReference[] = [];
    for (const [root, owners] of declarations) {
      const { kind } = owners[0];
      if (kind === "enum-member" || kind === "method" || isInterfaceDeclaration(root) || isTypeAliasDeclaration(root)) continue;

      walkTypeScriptNodes([root], node => {
        if (isExpressionWithTypeArguments(node)) return [node.expression];
        if (isTypeNode(node) || (isHeritageClause(node) && node.token === SyntaxKind.ImplementsKeyword)) return [];
        if (isAccessExpression(node)) {
          const access = staticMemberAccess(node);
          if (access) references.push({ ...access, expression: node, owners });
        } else if (isIdentifier(node) && node.parent) {
          const parent = node.parent;
          if (isShorthandPropertyAssignment(parent) && parent.name === node) {
            references.push({ name: node, expression: parent, owners, shorthand: parent });
          } else if (!("name" in parent && parent.name === node)
            && !("propertyName" in parent && parent.propertyName === node)) {
            references.push({ name: node, expression: node, owners });
          }
        }
      });
    }
    if (!references.length) continue;

    const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
    for (const [position, { name, expression, owners, receiver, shorthand }] of references.entries()) {
      const binding = shorthand ? checker.getShorthandAssignmentValueSymbol(shorthand) : bindings[position];
      const target = resolveAlias(checker, binding);
      if (!target || !(target.flags & SymbolFlags.Variable)) continue;

      const ids = new Set<string>();
      for (const handle of target.declarations) {
        const variable = index.resolveVariable(handle);
        if (variable) ids.add(variable.id);
      }
      if (!ids.size || (receiver && !isNamespaceReference(receiver, checker))) continue;

      const kinds = accessKinds(expression);
      const { line, character } = source.getLineAndCharacterOfPosition(name.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const { id: from } of owners) {
        for (const to of ids) {
          for (const kind of kinds) relationships.push({ from, kind, to, evidence });
        }
      }
    }
  }
  return relationships;
}
