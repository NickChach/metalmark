import { SyntaxKind, type CallExpression, type Expression, type Node } from "typescript/ast";
import {
  isCallExpression, isClassLikeDeclaration, isComputedPropertyName, isDecorator, isExpressionWithTypeArguments,
  isFunctionDeclaration, isFunctionLikeDeclaration, isIdentifier, isTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import {
  indexTypeScriptDeclarations, resolveIndexedDeclaration, type TypeScriptDeclarationIndex,
} from "./typescript-declarations.ts";
import { withTypeScriptProject } from "./typescript-project.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

function resolveFunction(call: CallExpression, checker: Checker, index: TypeScriptDeclarationIndex) {
  const expression = unwrapExpression(call.expression);
  const access = staticMemberAccess(expression);
  if (access && !isNamespaceReference(access.receiver, checker)) return;
  const name = access?.name ?? (isIdentifier(expression) ? expression : undefined);
  if (!name) return;

  const target = resolveAlias(checker, checker.getSymbolAtLocation(name));
  if (!target) return;
  let handle = target.valueDeclaration;
  if (!handle || !isFunctionDeclaration.Handle(handle)) return;

  const declarationPath = handle.path;
  if (target.declarations.some(declaration => declaration.path !== declarationPath
    && isFunctionDeclaration.Handle(declaration))) {
    const selected = checker.getResolvedSignature(call).declaration;
    if (selected && isFunctionDeclaration.Handle(selected)
      && target.declarations.some(declaration => declaration.path === selected.path && declaration.index === selected.index)) {
      handle = selected;
    }
  }

  return resolveIndexedDeclaration(index, handle)?.symbols[0];
}

function callRoots(declaration: Node): readonly Node[] {
  if (isFunctionDeclaration(declaration) && declaration.body) {
    return [...declaration.parameters, declaration.body];
  }
  if (isVariableDeclaration(declaration)) {
    return declaration.initializer ? [declaration.name, declaration.initializer] : [declaration.name];
  }
  return [];
}

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.files.values()) {
    for (const [statement, callers] of declarations) {
      const roots = callRoots(statement);
      if (!roots.length) continue;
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
        if (isCallExpression(node)) {
          const target = resolveFunction(node, checker, index);
          if (target) {
            const position = source.getLineAndCharacterOfPosition(node.getStart(source));
            const evidence = { file, line: position.line + 1, column: position.character + 1 };
            for (const caller of callers) {
              calls.push({ from: caller.id, kind: "CALLS", to: target.id, evidence });
            }
          }
        }
      });
    }
  }
  return calls;
}

export function resolveTypeScriptCalls(configFile: string) {
  return withTypeScriptProject(configFile, context => ({
    configPath: context.configPath,
    calls: collectTypeScriptCalls(context.project.checker, indexTypeScriptDeclarations(context)).map(
      ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
    ),
  }));
}
