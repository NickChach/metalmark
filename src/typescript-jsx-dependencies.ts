import { LanguageVariant, type Identifier, type JsxTagNamePropertyAccess } from "typescript/ast";
import {
  isClassDeclaration, isFunctionDeclaration, isIdentifier, isJsxOpeningElement, isJsxSelfClosingElement,
  isPropertyAccessExpression,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { walkTypeScriptNodes } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "./typescript-declarations.ts";

interface RenderSite {
  tag: Identifier | JsxTagNamePropertyAccess;
  owners: readonly TopLevelSymbol[];
}

export function collectTypeScriptRenderRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
): DependencyRelationship[] {
  const relationships: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
    if (source.languageVariant !== LanguageVariant.JSX) continue;
    const sites: RenderSite[] = [];

    for (const [root, owners] of declarations) {
      const { kind } = owners[0];
      if (kind !== "function" && kind !== "class" && kind !== "variable") continue;

      walkTypeScriptNodes([root], node => {
        if (!isJsxOpeningElement(node) && !isJsxSelfClosingElement(node)) return;
        const tag = node.tagName;
        if (isPropertyAccessExpression(tag) || (isIdentifier(tag) && !/^[a-z]|-/u.test(tag.text))) {
          sites.push({ tag, owners });
        }
      });
    }
    if (!sites.length) continue;

    const bindings = checker.getSymbolAtLocation(sites.map(({ tag }) => isIdentifier(tag) ? tag : tag.name));
    for (const [position, { tag, owners }] of sites.entries()) {
      const declaration = resolveAlias(checker, bindings[position])?.valueDeclaration;
      if (!declaration) continue;

      const target = isFunctionDeclaration.Handle(declaration) || isClassDeclaration.Handle(declaration)
        ? index.resolveDeclaration(declaration)?.symbol
        : index.resolveVariable(declaration);
      if (!target || (isPropertyAccessExpression(tag) && !isNamespaceReference(tag.expression, checker))) continue;

      const { line, character } = source.getLineAndCharacterOfPosition(tag.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const { id: from } of owners) {
        relationships.push({ from, kind: "RENDERS", to: target.id, evidence });
      }
    }
  }
  return relationships;
}
