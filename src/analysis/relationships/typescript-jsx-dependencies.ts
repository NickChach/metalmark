import { LanguageVariant, type Identifier, type JsxTagNamePropertyAccess, type Node } from "typescript/ast";
import {
  isArrowFunction, isClassDeclaration, isFunctionDeclaration, isFunctionExpression,
  isIdentifier, isJsxOpeningElement, isJsxSelfClosingElement, isPropertyAccessExpression, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { FileNode } from "../../graph/source-identity.ts";
import { fileRelationships } from "./file-relationships.ts";
import { compilerLocation, hasOriginalSyntax } from "../source-mapping/source-locations.ts";
import { walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../syntax/typescript-binding-patterns.ts";
import { isNamespaceReference, resolveAlias } from "../syntax/typescript-bindings.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";

interface RenderSite {
  tag: Identifier | JsxTagNamePropertyAccess;
  owners: readonly { id: string }[];
}

export function collectTypeScriptRenderRelationships(
  checker: Checker,
  index: TypeScriptDeclarationIndex,
) {
  const { nodes, relationships, forFile } = fileRelationships();

  for (const { source, file, declarations, mapping } of index.sourceFiles()) {
    if (source.languageVariant !== LanguageVariant.JSX) continue;
    const sites: RenderSite[] = [];
    const { ownerFile, emit } = forFile(file);

    function collectSites(root: Node, owners: readonly (TopLevelSymbol | FileNode)[], fileScope = false) {
      const sharedDeclaration = owners.length > 1 && isVariableDeclaration(root) ? root : undefined;
      walkTypeScriptNodes([root], node => {
        if (fileScope && declarations.has(node) && !isArrowFunction(node) && !isFunctionExpression(node)) return [];
        if (!isJsxOpeningElement(node) && !isJsxSelfClosingElement(node)) return;
        const tag = node.tagName;
        if (mapping && !hasOriginalSyntax(mapping, node, tag.end)) return;
        if (isPropertyAccessExpression(tag) || (isIdentifier(tag) && !/^[a-z]|-/u.test(tag.text))) {
          sites.push({ tag, owners: sharedDeclaration ? bindingSiteOwners(node, sharedDeclaration, owners) : owners });
        }
      });
    }
    for (const [root, owners] of declarations) {
      // Scoped function expressions add call targets. Keep JSX at its enclosing render owner.
      if (isArrowFunction(root) || isFunctionExpression(root)) continue;
      const { kind } = owners[0];
      if (kind === "function" || kind === "class" || kind === "variable") collectSites(root, owners);
    }
    collectSites(source, [ownerFile], true);
    if (!sites.length) continue;

    const bindings = checker.getSymbolAtLocation(sites.map(({ tag }) => isIdentifier(tag) ? tag : tag.name));
    for (const [position, { tag, owners }] of sites.entries()) {
      const declaration = index.resolveValue(resolveAlias(checker, bindings[position]))?.valueDeclaration;
      if (!declaration) continue;

      const target = isFunctionDeclaration.Handle(declaration) || isClassDeclaration.Handle(declaration)
        ? index.resolveDeclaration(declaration)?.symbol
        : index.resolveVariable(declaration);
      if (!target || (isPropertyAccessExpression(tag) && !isNamespaceReference(tag.expression, checker))) continue;

      const evidence = { file, ...compilerLocation(source, tag) };
      for (const { id: from } of owners) {
        emit({ from, kind: "RENDERS", to: target.id, evidence });
      }
    }
  }
  return { nodes, relationships };
}
