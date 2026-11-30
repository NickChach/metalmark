import { SyntaxKind, type CallOrNewExpression, type Expression, type Node } from "typescript/ast";
import {
  isArrowFunction, isCallExpression, isClassDeclaration, isClassLikeDeclaration, isComputedPropertyName,
  isConstructorDeclaration, isDecorator,
  isElementAccessExpression, isEnumMember, isExpressionWithTypeArguments, isFunctionDeclaration, isFunctionExpression,
  isFunctionLikeDeclaration, isIdentifier, isMethodDeclaration, isNewExpression, isNumericLiteral, isPropertyAccessExpression,
  isPropertyDeclaration, isStringLiteralLikeNode, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { isExpressionWrapper, sourceLocation, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import {
  indexTypeScriptDeclarations, type SourceDeclarations, type TypeScriptDeclarationIndex,
} from "./typescript-declaration-index.ts";
import { withTypeScriptProject } from "./typescript-project.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

function resolveNamedBinding(expression: Expression, checker: Checker) {
  if (isIdentifier(expression)) {
    return { target: resolveAlias(checker, checker.getSymbolAtLocation(expression)) };
  }
  if (isPropertyAccessExpression(expression)) {
    return { target: resolveAlias(checker, checker.getSymbolAtLocation(expression.name)), receiver: expression.expression };
  }
  if (isElementAccessExpression(expression)
    && (isStringLiteralLikeNode(expression.argumentExpression) || isNumericLiteral(expression.argumentExpression))) {
    return {
      target: resolveAlias(checker, checker.getSymbolAtLocation(expression.argumentExpression)),
      receiver: expression.expression,
    };
  }
}

export function resolveTypeScriptCall(call: CallOrNewExpression, checker: Checker, index: TypeScriptDeclarationIndex) {
  const { target, receiver } = resolveNamedBinding(unwrapExpression(call.expression), checker) ?? {};
  if (!target?.valueDeclaration) return;
  let handle = target.valueDeclaration;

  if (isNewExpression(call)) {
    if (receiver && !isNamespaceReference(receiver, checker)) return;
    if (isClassDeclaration.Handle(handle)) return index.resolveDeclaration(handle)?.symbol;
    return index.resolveVariable(handle);
  }

  if (receiver && isMethodDeclaration.Handle(handle)) {
    const method = index.resolveDeclaration(handle)?.symbol;
    if (method && target.declarations.every(declaration => index.resolveDeclaration(declaration)?.symbol.id === method.id)) {
      return method;
    }
    return;
  }
  if (receiver && !isNamespaceReference(receiver, checker)) return;
  if (!isFunctionDeclaration.Handle(handle)) return index.resolveVariable(handle);

  const declarationPath = handle.path;
  if (target.declarations.some(declaration => declaration.path !== declarationPath
    && isFunctionDeclaration.Handle(declaration))) {
    const selected = checker.getResolvedSignature(call).declaration;
    if (selected && isFunctionDeclaration.Handle(selected)
      && target.declarations.some(declaration => declaration.path === selected.path && declaration.index === selected.index)) {
      handle = selected;
    }
  }

  return index.resolveDeclaration(handle)?.symbol;
}

function callRoots(declaration: Node, { declarations }: SourceDeclarations): readonly Node[] {
  if ((isFunctionDeclaration(declaration) || isMethodDeclaration(declaration)) && declaration.body) {
    return [...declaration.parameters, declaration.body];
  }
  if (isClassDeclaration(declaration)) {
    const roots: Node[] = [];
    for (const member of declaration.members) {
      if (isConstructorDeclaration(member) && member.body) {
        roots.push(...member.parameters, member.body);
      } else if (isPropertyDeclaration(member) && member.initializer && !declarations.has(member)) {
        roots.push(member.initializer);
      }
    }
    return roots;
  }
  if ((isPropertyDeclaration(declaration) || isEnumMember(declaration)) && declaration.initializer) {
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
  let argument = node;
  while (argument.parent && isExpressionWrapper(argument.parent) && argument.parent.expression === argument) {
    argument = argument.parent;
  }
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
    if (isClassLikeDeclaration(node)) {
      const evaluated: Node[] = node.modifiers?.filter(isDecorator) ?? [];
      for (const clause of node.heritageClauses ?? []) {
        if (clause.token !== SyntaxKind.ExtendsKeyword) continue;
        for (const base of clause.types) {
          if (isExpressionWithTypeArguments(base)) evaluated.push(base.expression);
        }
      }
      return evaluated;
    }
    if (isExpressionWithTypeArguments(node)) return [node.expression];
    if (isTypeNode(node)) return [];
    if (isCallExpression(node) || isNewExpression(node)) visit(node);
  });
}

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const indexedSource of index.sourceFiles()) {
    const { source, file, declarations } = indexedSource;
    for (const [statement, callers] of declarations) {
      const roots = callRoots(statement, indexedSource);
      if (!roots.length) continue;
      const owners = (isPropertyDeclaration(statement) || isEnumMember(statement)) && statement.parent
        ? [...callers, ...(declarations.get(statement.parent) ?? [])]
        : callers;
      walkCallsInExecutionScope(roots, call => {
        const target = resolveTypeScriptCall(call, checker, index);
        if (!target) return;
        const evidence = { file, ...sourceLocation(source, call) };
        for (const caller of owners) {
          calls.push({ from: caller.id, kind: "CALLS", to: target.id, evidence });
        }
      }, { includeInlineCallbacks: true });
    }
  }
  return calls;
}

export function resolveTypeScriptCalls(configFile: string) {
  return withTypeScriptProject(configFile, context => ({
    ...context.reportMetadata,
    calls: collectTypeScriptCalls(context.project.checker, indexTypeScriptDeclarations(context)).map(
      ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
    ),
  }));
}
