import { SyntaxKind, type ClassLikeDeclaration, type Expression, type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isAccessorDeclaration, isArrowFunction, isBindingElement, isCallExpression, isClassDeclaration, isClassLikeDeclaration, isClassStaticBlockDeclaration,
  isComputedPropertyName, isConstructorDeclaration, isDecorator, isEnumMember, isExportAssignment, isExpressionWithTypeArguments,
  isFunctionDeclaration, isFunctionExpression, isFunctionLikeDeclaration, isMethodDeclaration, isNewExpression,
  isObjectLiteralExpression, isParameterDeclaration, isPropertyAssignment, isPropertyDeclaration, isReturnStatement,
  isTaggedTemplateExpression, isTypeNode,
  isVariableDeclaration,
} from "typescript/ast/is";
import { outerExpression, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { isInvocation, type Invocation } from "./typescript-call-targets.ts";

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
  if ((isFunctionDeclaration(declaration) || isMethodDeclaration(declaration) || isAccessorDeclaration(declaration))
    && declaration.body) {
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
  if (isVariableDeclaration(declaration) || isPropertyDeclaration(declaration) || isPropertyAssignment(declaration)) {
    const roots: Node[] = isVariableDeclaration(declaration) ? [declaration.name] : [];
    if (!declaration.initializer) return roots;
    const initializer = unwrapExpression(declaration.initializer);
    if (isArrowFunction(initializer) || isFunctionExpression(initializer)) {
      return [...roots, ...initializer.parameters, initializer.body];
    }
    if (isVariableDeclaration(declaration) && isObjectLiteralExpression(initializer)) {
      for (const member of initializer.properties) {
        if (!indexedDeclarations.has(member)) roots.push(member);
        else if ("name" in member && isComputedPropertyName(member.name)) roots.push(member.name.expression);
      }
      return roots;
    }
    return [...roots, declaration.initializer];
  }
  if ((isParameterDeclaration(declaration) || isEnumMember(declaration))
    && declaration.initializer) {
    return [declaration.initializer];
  }
  return [];
}

function runsInline(node: Expression, includeInlineCallbacks: boolean): boolean {
  const expression = outerExpression(node);
  const parent = expression.parent;
  if (!parent) return false;
  if (isTaggedTemplateExpression(parent)) return parent.tag === expression;
  if (!isCallExpression(parent) && !isNewExpression(parent)) return false;
  return parent.expression === expression
    || (includeInlineCallbacks && (parent.arguments?.some(argument => argument === expression) ?? false));
}

function isReturnedObjectMember(member: Node): boolean {
  const object = member.parent;
  if (!object || !isObjectLiteralExpression(object)) return false;
  const expression = outerExpression(object);
  const parent = expression.parent;
  return !!parent && (
    (isReturnStatement(parent) && parent.expression === expression)
    || (isArrowFunction(parent) && parent.body === expression)
  );
}

interface WalkCallOptions {
  includeInlineCallbacks?: boolean;
  includeReturnedObjectMembers?: boolean;
  includeLocalFunctions?: boolean;
  skipDeclarations?: ReadonlyMap<Node, unknown>;
}

export function walkCallsInExecutionScope(
  roots: readonly Node[],
  visit: (call: Invocation) => void,
  {
    includeInlineCallbacks = false,
    includeReturnedObjectMembers = false,
    includeLocalFunctions = false,
    skipDeclarations,
  }: WalkCallOptions = {},
): void {
  walkTypeScriptNodes(roots, node => {
    if (skipDeclarations?.has(node)) return [];
    if (isFunctionLikeDeclaration(node)) {
      if (isArrowFunction(node) || isFunctionExpression(node)) {
        const expression = outerExpression(node);
        const parent = expression.parent;
        if (runsInline(node, includeInlineCallbacks)
          || (includeLocalFunctions && parent && (
            ((isVariableDeclaration(parent) || isParameterDeclaration(parent) || isBindingElement(parent))
              && parent.initializer === expression)
            || (isExportAssignment(parent) && !parent.isExportEquals && parent.expression === expression)
          ))
          || (includeReturnedObjectMembers && parent && isPropertyAssignment(parent) && isReturnedObjectMember(parent))) {
          return [...node.parameters, node.body];
        }
      }
      if (includeLocalFunctions && isFunctionDeclaration(node) && node.body) {
        return [...parameterCallRoots(node.parameters), node.body];
      }
      const name = "name" in node ? node.name : undefined;
      const roots = name && isComputedPropertyName(name) ? [name.expression] : [];
      if (includeReturnedObjectMembers && (isMethodDeclaration(node) || isAccessorDeclaration(node))
        && node.body && isReturnedObjectMember(node)) {
        return [...roots, ...parameterCallRoots(node.parameters), node.body];
      }
      return roots;
    }
    if (isClassLikeDeclaration(node)) return classHeaderExpressions(node);
    if (isExpressionWithTypeArguments(node)) return [node.expression];
    if (isTypeNode(node)) return [];
    if (isInvocation(node)) visit(node);
  });
}
