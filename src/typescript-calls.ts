import { NodeFlags, SyntaxKind, type CallExpression, type Expression, type Node } from "typescript/ast";
import {
  isArrowFunction, isCallExpression, isClassLikeDeclaration, isComputedPropertyName, isDecorator,
  isElementAccessExpression, isExpressionWithTypeArguments, isFunctionDeclaration, isFunctionExpression,
  isFunctionLikeDeclaration, isIdentifier, isMethodDeclaration, isNumericLiteral, isPropertyAccessExpression,
  isStringLiteralLikeNode, isTypeNode, isVariableDeclaration, isVariableDeclarationList,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import { indexTypeScriptDeclarations, type TypeScriptDeclarationIndex } from "./typescript-declarations.ts";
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

export function resolveTypeScriptCall(call: CallExpression, checker: Checker, index: TypeScriptDeclarationIndex) {
  const { target, receiver } = resolveNamedBinding(unwrapExpression(call.expression), checker) ?? {};
  if (!target?.valueDeclaration) return;
  let handle = target.valueDeclaration;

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

function callRoots(declaration: Node): readonly Node[] {
  if ((isFunctionDeclaration(declaration) || isMethodDeclaration(declaration)) && declaration.body) {
    return [...declaration.parameters, declaration.body];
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

export function walkCallsInExecutionScope(roots: readonly Node[], visit: (call: CallExpression) => void): void {
  walkTypeScriptNodes(roots, node => {
    if (isFunctionLikeDeclaration(node)) {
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
    if (isCallExpression(node)) visit(node);
  });
}

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
    for (const [statement, callers] of declarations) {
      const roots = callRoots(statement);
      if (!roots.length) continue;
      walkCallsInExecutionScope(roots, call => {
        const target = resolveTypeScriptCall(call, checker, index);
        if (!target) return;
        const position = source.getLineAndCharacterOfPosition(call.getStart(source));
        const evidence = { file, line: position.line + 1, column: position.character + 1 };
        for (const caller of callers) {
          calls.push({ from: caller.id, kind: "CALLS", to: target.id, evidence });
        }
      });
    }
  }
  return calls;
}

export function collectTypeScriptFunctionAliases(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const references: DependencyRelationship[] = [];
  for (const { source, file, declarations } of index.sourceFiles()) {
    for (const [node, [alias]] of declarations) {
      if (!isVariableDeclaration(node) || !node.initializer || !isIdentifier(node.name)) continue;
      if (!node.parent || !isVariableDeclarationList(node.parent)
        || (node.parent.flags & NodeFlags.BlockScoped) !== NodeFlags.Const) continue;

      const initializer = unwrapExpression(node.initializer);
      const { target, receiver } = resolveNamedBinding(initializer, checker) ?? {};
      if (!target || (receiver && !isNamespaceReference(receiver, checker))) continue;

      const targets = new Set<string>();
      for (const handle of target.declarations) {
        if (!isFunctionDeclaration.Handle(handle)) continue;
        const target = index.resolveDeclaration(handle)?.symbol;
        if (target) targets.add(target.id);
      }
      if (!targets.size) continue;

      const { line, character } = source.getLineAndCharacterOfPosition(initializer.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const to of targets) {
        references.push({ from: alias.id, kind: "REFERENCES", to, evidence });
      }
    }
  }
  return references;
}

export function resolveTypeScriptCalls(configFile: string) {
  return withTypeScriptProject(configFile, context => ({
    configPath: context.configPath,
    calls: collectTypeScriptCalls(context.project.checker, indexTypeScriptDeclarations(context)).map(
      ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
    ),
  }));
}
