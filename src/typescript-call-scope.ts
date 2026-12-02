import { SyntaxKind, type CallOrNewExpression, type ClassLikeDeclaration, type Expression, type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isArrowFunction, isCallExpression, isClassDeclaration, isClassLikeDeclaration, isClassStaticBlockDeclaration,
  isComputedPropertyName, isConstructorDeclaration, isDecorator, isEnumMember, isExpressionWithTypeArguments,
  isFunctionDeclaration, isFunctionExpression, isFunctionLikeDeclaration, isMethodDeclaration, isNewExpression,
  isParameterDeclaration, isPropertyAssignment, isPropertyDeclaration, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import { outerExpression, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";

function classHeaderExpressions(declaration: ClassLikeDeclaration): Node[] {
  const expressions: Node[] = declaration.modifiers?.filter(isDecorator) ?? [];
  for (const clause of declaration.heritageClauses ?? []) {
    if (clause.token !== SyntaxKind.ExtendsKeyword) continue;
    for (const base of clause.types) {
      if (isExpressionWithTypeArguments(base)) expressions.push(base.expression);
    }
  }
  return expressions;
}

function parameterCallRoots(parameters: readonly ParameterDeclaration[]): Node[] {
  const roots: Node[] = [];
  for (const { name, initializer } of parameters) {
    roots.push(name);
    if (initializer) roots.push(initializer);
  }
  return roots;
}

export function callRoots(declaration: Node, indexedDeclarations: ReadonlyMap<Node, unknown>): readonly Node[] {
  if ((isFunctionDeclaration(declaration) || isMethodDeclaration(declaration)) && declaration.body) {
    return [...parameterCallRoots(declaration.parameters), declaration.body];
  }
  if (isClassDeclaration(declaration)) {
    const roots = classHeaderExpressions(declaration);
    for (const member of declaration.members) {
      member.forEachChild(child => {
        if (isDecorator(child)) roots.push(child);
        if (isComputedPropertyName(child)) roots.push(child.expression);
      });
      if (isFunctionLikeDeclaration(member)) {
        for (const parameter of member.parameters) roots.push(...(parameter.modifiers?.filter(isDecorator) ?? []));
      }
      if (isConstructorDeclaration(member) && member.body) {
        roots.push(...parameterCallRoots(member.parameters), member.body);
      } else if (isPropertyDeclaration(member) && member.initializer && !indexedDeclarations.has(member)) {
        roots.push(member.initializer);
      } else if (isClassStaticBlockDeclaration(member)) {
        roots.push(member.body);
      }
    }
    return roots;
  }
  if ((isPropertyDeclaration(declaration) || isPropertyAssignment(declaration)
    || isParameterDeclaration(declaration) || isEnumMember(declaration)) && declaration.initializer) {
    return [declaration.initializer];
  }
  if (isVariableDeclaration(declaration)) {
    if (!declaration.initializer) return [declaration.name];
    const initializer = unwrapExpression(declaration.initializer);
    if (isArrowFunction(initializer) || isFunctionExpression(initializer)) {
      return [declaration.name, ...initializer.parameters, initializer.body];
    }
    return [declaration.name, declaration.initializer];
  }
  return [];
}

function isInlineCallback(node: Expression): boolean {
  const argument = outerExpression(node);
  const parent = argument.parent;
  return !!parent && (isCallExpression(parent) || isNewExpression(parent))
    && (parent.arguments?.some(candidate => candidate === argument) ?? false);
}

export function walkCallsInExecutionScope(
  roots: readonly Node[],
  visit: (call: CallOrNewExpression) => void,
  { includeInlineCallbacks = false } = {},
): void {
  walkTypeScriptNodes(roots, node => {
    if (isFunctionLikeDeclaration(node)) {
      if (includeInlineCallbacks && (isArrowFunction(node) || isFunctionExpression(node)) && isInlineCallback(node)) {
        return [...node.parameters, node.body];
      }
      const name = "name" in node ? node.name : undefined;
      return name && isComputedPropertyName(name) ? [name.expression] : [];
    }
    if (isClassLikeDeclaration(node)) return classHeaderExpressions(node);
    if (isExpressionWithTypeArguments(node)) return [node.expression];
    if (isTypeNode(node)) return [];
    if (isCallExpression(node) || isNewExpression(node)) visit(node);
  });
}
