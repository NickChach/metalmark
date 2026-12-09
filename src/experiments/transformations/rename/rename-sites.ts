import type { Node, SourceFile } from "typescript/ast";
import {
  isElementAccessExpression, isExportDeclaration, isExportSpecifier, isIdentifier, isImportDeclaration,
  isImportSpecifier, isShorthandPropertyAssignment, isStringLiteral,
} from "typescript/ast/is";
import type { Checker, Symbol } from "typescript/sync";
import { staticMemberAccess, walkTypeScriptNodes } from "../../../analysis/syntax/typescript-ast.ts";
import { findLiteralMemberBinding, resolveAlias, resolvesToDeclaration } from "../../../analysis/syntax/typescript-bindings.ts";

export function renameBinding(checker: Checker, node: Node) {
  const parent = node.parent;
  if (parent && isShorthandPropertyAssignment(parent) && parent.name === node) {
    return { binding: checker.getShorthandAssignmentValueSymbol(parent), explicitAlias: false };
  }
  if (parent && isElementAccessExpression(parent) && parent.argumentExpression === node) {
    const access = staticMemberAccess(parent);
    const binding = checker.getSymbolAtLocation(node) ?? (access && findLiteralMemberBinding(checker, access));
    return { binding, explicitAlias: false };
  }
  const specifier = parent && (isImportSpecifier(parent) || isExportSpecifier(parent)) ? parent : undefined;
  if (specifier && (specifier.propertyName ?? specifier.name) === node) {
    return { binding: moduleInput(checker, specifier), explicitAlias: false };
  }
  return { binding: checker.getSymbolAtLocation(node), explicitAlias: specifier !== undefined };
}

function moduleInput(checker: Checker, specifier: Node) {
  if (!isImportSpecifier(specifier) && !isExportSpecifier(specifier)) return;
  const statement = isImportSpecifier(specifier)
    ? specifier.parent?.parent?.parent
    : specifier.parent?.parent;
  const moduleSpecifier = statement && (isImportDeclaration(statement) || isExportDeclaration(statement))
    ? statement.moduleSpecifier : undefined;
  if (!moduleSpecifier) {
    return isExportSpecifier(specifier) ? checker.getExportSpecifierLocalTargetSymbol(specifier) : undefined;
  }
  const binding = resolveAlias(checker, checker.getSymbolAtLocation(moduleSpecifier));
  const name = (specifier.propertyName ?? specifier.name).text;
  return binding && checker.getExportsOfModule(binding).find(symbol => symbol.name === name);
}

export interface RenameSite {
  offset: number;
  length: number;
  replacement?: string;
  // A shorthand object key keeps its name, while its inserted value is renamed.
  referenceOffset?: number;
  resolvesToTarget: boolean;
}

export function renameSites(source: SourceFile, checker: Checker, declaration: Node, oldName: string, newName: string) {
  const renamedSymbols = new Map<number, boolean>();
  function changesName(binding: Symbol | undefined): boolean {
    if (!binding || binding.name !== oldName) return false;
    const cached = renamedSymbols.get(binding.id);
    if (cached !== undefined) return cached;
    renamedSymbols.set(binding.id, false);
    const changes = binding.declarations.some(handle => {
      const node = handle.resolve();
      if (node === declaration) return true;
      return !!node && (isImportSpecifier(node) || isExportSpecifier(node))
        && !node.propertyName && changesName(moduleInput(checker, node));
    });
    renamedSymbols.set(binding.id, changes);
    return changes;
  }

  const sites: RenameSite[] = [];
  walkTypeScriptNodes(source.statements, node => {
    if (!isIdentifier(node) && !(isStringLiteral(node) && node.parent && (
      isImportSpecifier(node.parent) || isExportSpecifier(node.parent) || isElementAccessExpression(node.parent)
    ))) return;
    if (node.text !== oldName && node.text !== newName) return;

    const { binding, explicitAlias } = renameBinding(checker, node);
    const offset = node.getStart(source);
    const length = node.end - offset;
    if (node.text === newName || explicitAlias || !changesName(binding)) {
      // Existing references that already resolve to the target must still reach it after renaming.
      const resolvesToTarget = resolvesToDeclaration(checker, binding, declaration);
      if (resolvesToTarget || node.text === newName) sites.push({ offset, length, resolvesToTarget });
      return;
    }

    const { parent } = node;
    const shorthand = parent && isShorthandPropertyAssignment(parent) && parent.name === node;
    // The computed key preserves an own property instead of invoking object literal prototype syntax.
    const key = node.text === "__proto__" ? '["__proto__"]' : node.getText(source);
    const prefix = shorthand ? key + ": " : isStringLiteral(node) ? '"' : "";
    const replacement = prefix + newName + (isStringLiteral(node) ? '"' : "");
    sites.push({ offset, length, replacement, referenceOffset: shorthand ? prefix.length : 0, resolvesToTarget: true });
  });
  return sites;
}
