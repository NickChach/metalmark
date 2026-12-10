import { LanguageVariant, type Identifier, type JsxTagNamePropertyAccess, type Node } from "typescript/ast";
import {
  isArrowFunction, isClassDeclaration, isExportAssignment, isExpressionStatement, isFunctionDeclaration, isFunctionExpression,
  isIdentifier, isJsxOpeningElement, isJsxSelfClosingElement, isPropertyAccessExpression, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";
import { sourceLocation, unwrapExpression, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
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
  const relationships: DependencyRelationship[] = [];
  const nodes: FileNode[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
    if (source.languageVariant !== LanguageVariant.JSX) continue;
    const sites: RenderSite[] = [];
    const ownerFile = fileNode(file);

    function collectSites(root: Node, owners: readonly (TopLevelSymbol | FileNode)[]) {
      const sharedDeclaration = owners.length > 1 && isVariableDeclaration(root) ? root : undefined;
      walkTypeScriptNodes([root], node => {
        if (!isJsxOpeningElement(node) && !isJsxSelfClosingElement(node)) return;
        const tag = node.tagName;
        if (isPropertyAccessExpression(tag) || (isIdentifier(tag) && !/^[a-z]|-/u.test(tag.text))) {
          sites.push({ tag, owners: sharedDeclaration ? bindingSiteOwners(node, sharedDeclaration, owners) : owners });
        }
      });
    }
    for (const [root, owners] of declarations) {
      const { kind } = owners[0];
      if (kind === "function" || kind === "class" || kind === "variable") collectSites(root, owners);
    }
    for (const statement of source.statements) {
      if (isExpressionStatement(statement)) {
        collectSites(statement.expression, [ownerFile]);
      } else if (isExportAssignment(statement) && !statement.isExportEquals) {
        const expression = unwrapExpression(statement.expression);
        if (isArrowFunction(expression) || isFunctionExpression(expression)) collectSites(expression, [ownerFile]);
      }
    }
    if (!sites.length) continue;

    let hasFileEdges = false;
    const bindings = checker.getSymbolAtLocation(sites.map(({ tag }) => isIdentifier(tag) ? tag : tag.name));
    for (const [position, { tag, owners }] of sites.entries()) {
      const declaration = resolveAlias(checker, bindings[position])?.valueDeclaration;
      if (!declaration) continue;

      const target = isFunctionDeclaration.Handle(declaration) || isClassDeclaration.Handle(declaration)
        ? index.resolveDeclaration(declaration)?.symbol
        : index.resolveVariable(declaration);
      if (!target || (isPropertyAccessExpression(tag) && !isNamespaceReference(tag.expression, checker))) continue;

      const evidence = { file, ...sourceLocation(source, tag) };
      for (const { id: from } of owners) {
        if (from === ownerFile.id) hasFileEdges = true;
        relationships.push({ from, kind: "RENDERS", to: target.id, evidence });
      }
    }
    if (hasFileEdges) nodes.push(ownerFile);
  }
  return { nodes, relationships };
}
