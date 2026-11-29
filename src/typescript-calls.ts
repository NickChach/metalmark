import { dirname } from "node:path";
import type { Expression, Node } from "typescript/ast";
import {
  isCallExpression, isClassLikeDeclaration, isFunctionDeclaration, isFunctionLikeDeclaration,
  isIdentifier, isNamespaceImport, isParenthesizedExpression, isPropertyAccessExpression,
  isSourceFile, isTypeNode,
} from "typescript/ast/is";
import { type Checker, SymbolFlags } from "typescript/sync";
import { getSymbolIdentity } from "./source-identity.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

function resolveFunction(expression: Expression, checker: Checker) {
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

  const declaration = handle.resolve();
  if (declaration?.name && isSourceFile(declaration.parent)) {
    return { kind: "function", name: declaration.name.text, file: declaration.parent.fileName };
  }
}

export function collectTypeScriptCalls({ configPath, project, sourceFiles }: TypeScriptProjectContext): ResolvedCall[] {
  const directory = dirname(configPath);
  const localFiles = new Set(sourceFiles);
  const calls: ResolvedCall[] = [];

  for (const path of [...sourceFiles].sort()) {
    const source = project.program.getSourceFile(path);
    if (!source) throw new Error(`TypeScript could not load the source file at ${path}`);

    for (const statement of source.statements) {
      if (!isFunctionDeclaration(statement) || !statement.name || !statement.body) continue;
      const caller = getSymbolIdentity(directory, { kind: "function", name: statement.name.text, file: path });

      const visit = (node: Node): void => {
        if (isFunctionLikeDeclaration(node) || isClassLikeDeclaration(node) || isTypeNode(node)) return;
        if (isCallExpression(node)) {
          const target = resolveFunction(node.expression, project.checker);
          if (target && localFiles.has(target.file)) {
            const position = source.getLineAndCharacterOfPosition(node.getStart(source));
            calls.push({
              callerId: caller.id,
              calleeId: getSymbolIdentity(directory, target).id,
              file: caller.file,
              line: position.line + 1,
              column: position.character + 1,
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
    calls: collectTypeScriptCalls(context),
  }));
}
