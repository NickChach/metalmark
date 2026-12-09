import type { Node, SourceFile } from "typescript/ast";
import {
  isBindingElement, isComputedPropertyName, isElementAccessExpression, isExportDeclaration, isExportSpecifier,
  isIdentifier, isImportDeclaration, isImportSpecifier, isObjectBindingPattern, isShorthandPropertyAssignment,
  isStringLiteralLikeNode,
} from "typescript/ast/is";
import type { Checker, Symbol } from "typescript/sync";
import { outerExpression, staticMemberAccess, staticPropertyName, walkTypeScriptNodes } from "../../../analysis/syntax/typescript-ast.ts";
import { findLiteralMemberBinding, resolveAlias, resolvesToDeclaration } from "../../../analysis/syntax/typescript-bindings.ts";

function memberSite(node: Node) {
  const outer = outerExpression(node);
  const computed = outer.parent && isComputedPropertyName(outer.parent) ? outer.parent : undefined;
  const key = computed ?? node;
  const element = key.parent;
  if (!element || !isBindingElement(element) || element.dotDotDotToken
    || !element.parent || !isObjectBindingPattern(element.parent)) return;
  const member = staticPropertyName(element.propertyName ?? element.name);
  if (member?.name === node) return { pattern: element.parent, key: member.key, shorthand: !element.propertyName };
}

export function renameBinding(checker: Checker, node: Node) {
  const parent = node.parent;
  const member = memberSite(node);
  if (member) {
    const binding = checker.getPropertyOfType(checker.getTypeAtLocation(member.pattern), member.key);
    return { binding, explicitAlias: false };
  }
  if (parent && isShorthandPropertyAssignment(parent) && parent.name === node) {
    return { binding: checker.getShorthandAssignmentValueSymbol(parent), explicitAlias: false };
  }
  const outer = outerExpression(node);
  if (outer.parent && isElementAccessExpression(outer.parent) && outer.parent.argumentExpression === outer) {
    const access = staticMemberAccess(outer.parent);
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
    if (!isIdentifier(node) && !isStringLiteralLikeNode(node)) return;
    if (node.text !== oldName && node.text !== newName) return;
    if (isStringLiteralLikeNode(node)) {
      const parent = outerExpression(node).parent;
      if (!memberSite(node) && (!parent ||
        (!isImportSpecifier(parent) && !isExportSpecifier(parent) && !isElementAccessExpression(parent)))) return;
    }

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
    const prefix = shorthand ? key + ": " : "";
    const renamed = isStringLiteralLikeNode(node) ? JSON.stringify(newName) : newName;
    const replacement = memberSite(node)?.shorthand ? `${renamed}: ${node.getText(source)}` : prefix + renamed;
    sites.push({ offset, length, replacement, referenceOffset: shorthand ? prefix.length : 0, resolvesToTarget: true });
  });
  return sites;
}
