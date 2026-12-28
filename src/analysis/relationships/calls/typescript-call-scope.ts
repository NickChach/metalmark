import { SyntaxKind, type ClassLikeDeclaration, type Expression, type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isAccessorDeclaration, isArrowFunction, isAssignmentOperator, isBinaryExpression, isBindingElement, isCallExpression, isClassDeclaration, isClassLikeDeclaration, isClassStaticBlockDeclaration,
  isConditionalExpression, isJsxAttribute, isJsxElement, isJsxExpression,
  isComputedPropertyName, isConstructorDeclaration, isDecorator, isEnumMember, isExportAssignment, isExpressionWithTypeArguments,
  isFunctionDeclaration, isFunctionExpression, isFunctionLikeDeclaration, isMethodDeclaration, isNewExpression,
  isObjectLiteralExpression, isParameterDeclaration, isPropertyAssignment, isPropertyDeclaration,
  isTypeNode,
  isVariableDeclaration,
} from "typescript/ast/is";
import { directInvocation, isDirectlyReturned, isReturnedObjectMember, outerExpression, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { isFunctionValue } from "../values/typescript-value-access.ts";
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
  if (isArrowFunction(declaration) || isFunctionExpression(declaration)) return [...declaration.parameters, declaration.body];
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
  if (directInvocation(node)) return true;
  const expression = outerExpression(node);
  const parent = expression.parent;
  return includeInlineCallbacks && !!parent && (isCallExpression(parent) || isNewExpression(parent))
    && !!parent.arguments?.some(argument => argument === expression);
}

// Both branches contribute calls to their enclosing scope. Stop at a
// stored value, a condition or any other intervening execution boundary.
function callbackValue(node: Expression) {
  let value = node;
  for (;;) {
    const expression = outerExpression(value);
    const parent = expression.parent;
    if (!parent || !(isConditionalExpression(parent) || isBinaryExpression(parent) && !isAssignmentOperator(parent.operatorToken.kind))
      || !isFunctionValue(expression)) return value;
    value = parent;
  }
}

interface WalkCallOptions {
  includeInlineCallbacks?: boolean;
  includeDeferredCallbacks?: boolean;
  includeLocalFunctions?: boolean;
  skipDeclarations?: Pick<ReadonlySet<Node>, "has">;
}

export function walkCallsInExecutionScope(
  roots: readonly Node[],
  visit: (call: Invocation) => void,
  {
    includeInlineCallbacks = false,
    includeDeferredCallbacks = false,
    includeLocalFunctions = false,
    skipDeclarations,
  }: WalkCallOptions = {},
): void {
  function visitsMember(member: Node) {
    const object = member.parent;
    return includeDeferredCallbacks && (isReturnedObjectMember(member)
      || (object && isObjectLiteralExpression(object) && runsInline(object, true)));
  }

  walkTypeScriptNodes(roots, node => {
    if (skipDeclarations?.has(node)) return [];
    if (isFunctionLikeDeclaration(node)) {
      if (isArrowFunction(node) || isFunctionExpression(node)) {
        const value = includeDeferredCallbacks ? callbackValue(node) : node;
        const expression = outerExpression(value);
        const parent = expression.parent;
        if (runsInline(value, includeInlineCallbacks)
          || (includeLocalFunctions && parent && (
            ((isVariableDeclaration(parent) || isParameterDeclaration(parent) || isBindingElement(parent))
              && parent.initializer === expression)
            || (isExportAssignment(parent) && !parent.isExportEquals && parent.expression === expression)
          ))
          || (includeDeferredCallbacks && (isDirectlyReturned(value)
            || parent && isJsxExpression(parent) && parent.parent && (isJsxAttribute(parent.parent) || isJsxElement(parent.parent))))
          || (parent && isPropertyAssignment(parent) && visitsMember(parent))) {
          return [...node.parameters, node.body];
        }
      }
      if (includeLocalFunctions && isFunctionDeclaration(node) && node.body) {
        return [...parameterCallRoots(node.parameters), node.body];
      }
      const name = "name" in node ? node.name : undefined;
      const roots = name && isComputedPropertyName(name) ? [name.expression] : [];
      if ((isMethodDeclaration(node) || isAccessorDeclaration(node)) && node.body && visitsMember(node)) {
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
