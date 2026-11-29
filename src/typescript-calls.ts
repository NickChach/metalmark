import type { Expression, Node } from "typescript/ast";
import {
  isCallExpression, isClassLikeDeclaration, isFunctionDeclaration, isFunctionLikeDeclaration,
  isIdentifier, isNamespaceImport, isParenthesizedExpression, isPropertyAccessExpression,
  isTypeNode,
} from "typescript/ast/is";
import { type Checker, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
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

function resolveFunction(expression: Expression, checker: Checker, index: TypeScriptDeclarationIndex) {
  while (isParenthesizedExpression(expression)) {
    expression = expression.expression;
  }
  if (isPropertyAccessExpression(expression) && isIdentifier(expression.expression)) {
    const receiver = checker.getSymbolAtLocation(expression.expression);
    if (!receiver?.declarations.some(isNamespaceImport.Handle)) return;
    expression = expression.name;
  }
  if (!isIdentifier(expression)) return;

  const binding = checker.getSymbolAtLocation(expression);
  if (!binding) return;
  const target = binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding;
  const handle = target.valueDeclaration;
  if (!handle || !isFunctionDeclaration.Handle(handle)) return;

  return resolveIndexedDeclaration(index, handle)?.symbols[0];
}

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.files.values()) {
    for (const [statement, [caller]] of declarations) {
      if (!isFunctionDeclaration(statement) || !statement.body) continue;
      const visit = (node: Node): void => {
        if (isFunctionLikeDeclaration(node) || isClassLikeDeclaration(node) || isTypeNode(node)) return;
        if (isCallExpression(node)) {
          const target = resolveFunction(node.expression, checker, index);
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
        node.forEachChild(visit);
      };

      statement.parameters.forEach(visit);
      visit(statement.body);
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
