import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";
import { isJsxExpression, isToken, isVariableDeclaration, isVariableStatement } from "typescript/ast/is";
import { walkTypeScriptNodes } from "./typescript-ast.ts";

const directive = /@(?:ts-(?:expect-error|ignore|check|nocheck)|jsx\w*|type|param|returns?|template|satisfies|typedef|overload)\b[^\r\n]*/gu;

/** Compare parsed structure and token spellings without source positions or ordinary trivia. */
export function declarationSyntax(source: SourceFile, declaration: Node, dependencyCounts?: ReadonlyMap<number, number>): string {
  const parts: (number | string)[] = [];
  let suppressedUntil = 0;
  const statement = declaration.parent?.parent;
  const variable = isVariableDeclaration(declaration) && statement && isVariableStatement(statement) ? statement : undefined;
  walkTypeScriptNodes([variable ?? declaration], node => {
    // Keep export and binding keywords, but isolate this declarator from its siblings.
    if (variable && node.kind === SyntaxKind.SyntaxList && node.parent === variable.declarationList) {
      return [declaration];
    }
    parts.push(node.kind);
    if (isToken(node)) {
      const start = node.kind === SyntaxKind.JsxText ? node.pos : node.getStart(source);
      const trivia = source.text.slice(node.pos, start);
      // Suppression directives and JSDoc type annotations can affect checking.
      for (const match of trivia.matchAll(directive)) {
        parts.push(match[0]);
        if (/^@ts-(?:expect-error|ignore)\b/u.test(match[0])) {
          // TypeScript looks back through blank lines and // comments only.
          const lines = trivia.slice(match.index).split(/\r\n|[\r\n\u2028\u2029]/u);
          if (lines.length > 1 && lines.slice(1, -1).every(line => /^\s*(?:\/\/.*)?$/u.test(line))) {
            const { line } = source.getLineAndCharacterOfPosition(start);
            suppressedUntil = source.getLineStarts()[line + 1] ?? source.text.length;
          }
        }
      }
      // A line break can move just part of a statement outside the directive's reach.
      if (start < suppressedUntil) parts.push("suppressed");
      parts.push(source.text.slice(start, node.end).replaceAll("\r\n", "\n"));
      // The ordered targets alone cannot distinguish a local call swapping places with an external one.
      // Anchor each group of targets to its token without retaining absolute offsets.
      parts.push(dependencyCounts?.get(start) ?? 0);
      return [];
    }
    // A line break can change statement boundaries even when every token stays the same.
    const children = node.getChildren(source).filter(child => {
      if (child.kind === SyntaxKind.JSDoc) return false;
      // JSX comments are empty expressions in the parsed tree.
      if (isJsxExpression(child) && !child.expression) return !!child.getText(source).match(directive);
      return true;
    });
    parts.push(children.length);
    return children;
  });
  return JSON.stringify(parts);
}
