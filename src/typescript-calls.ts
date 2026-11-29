import { SyntaxKind, type CallExpression, type Expression, type Node } from "typescript/ast";
import {
  isCallExpression, isClassLikeDeclaration, isComputedPropertyName, isDecorator, isExpressionWithTypeArguments,
  isFunctionDeclaration, isFunctionLikeDeclaration, isIdentifier, isTypeNode,
} from "typescript/ast/is";
import { type Checker, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "./typescript-ast.ts";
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

function resolveBinding(checker: Checker, name: Node) {
  const binding = checker.getSymbolAtLocation(name);
  return binding && (binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding);
}

function isNamespaceReference(expression: Expression, checker: Checker): boolean {
  let receiver = unwrapExpression(expression);
  for (let access = staticMemberAccess(receiver); access; access = staticMemberAccess(receiver)) {
    const binding = resolveBinding(checker, access.name);
    if (!binding || !(binding.flags & SymbolFlags.Module)) return false;
    receiver = unwrapExpression(access.receiver);
  }
  if (!isIdentifier(receiver)) return false;
  const binding = resolveBinding(checker, receiver);
  return !!binding && !!(binding.flags & SymbolFlags.Module);
}

function resolveFunction(call: CallExpression, checker: Checker, index: TypeScriptDeclarationIndex) {
  const expression = unwrapExpression(call.expression);
  const access = staticMemberAccess(expression);
  if (access && !isNamespaceReference(access.receiver, checker)) return;
  const name = access?.name ?? (isIdentifier(expression) ? expression : undefined);
  if (!name) return;

  const target = resolveBinding(checker, name);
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

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.files.values()) {
    for (const [statement, [caller]] of declarations) {
      if (!isFunctionDeclaration(statement) || !statement.body) continue;
      walkTypeScriptNodes([...statement.parameters, statement.body], node => {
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
        if (isTypeNode(node)) return [];
        if (isCallExpression(node)) {
          const target = resolveFunction(node, checker, index);
          if (target) {
            const position = source.getLineAndCharacterOfPosition(node.getStart(source));
            calls.push({
              from: caller.id,
              kind: "CALLS",
              to: target.id,
              evidence: { file, line: position.line + 1, column: position.character + 1 },
            });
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
