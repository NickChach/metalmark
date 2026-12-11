import { SyntaxKind, type Expression, type Node, type SourceFile } from "typescript/ast";
import {
  isArrayLiteralExpression, isBinaryExpression, isBindingElement, isComputedPropertyName, isElementAccessExpression,
  isExportDeclaration, isExportSpecifier, isIdentifier, isImportDeclaration, isImportSpecifier, isIndexedAccessTypeNode,
  isLiteralTypeNode, isObjectBindingPattern, isObjectLiteralExpression, isParenthesizedTypeNode,
  isShorthandPropertyAssignment, isStringLiteralLikeNode,
} from "typescript/ast/is";
import type { Checker, Symbol } from "typescript/sync";
import { assignmentPropertyBinding } from "../../../analysis/relationships/values/typescript-value-bindings.ts";
import { readAssignmentProperties } from "../../../analysis/relationships/values/typescript-value-destructuring.ts";
import {
  outerExpression, staticMemberAccess, staticPropertyName, unwrapExpression, walkTypeScriptNodes,
} from "../../../analysis/syntax/typescript-ast.ts";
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

export function assignmentProperties(source: SourceFile) {
  const properties = new Map<Node, { source: Expression; path: readonly (string | number)[]; key: string }>();
  walkTypeScriptNodes(source.statements, node => {
    if (!isBinaryExpression(node) || node.operatorToken.kind !== SyntaxKind.EqualsToken) return;
    const target = unwrapExpression(node.left);
    if (!isObjectLiteralExpression(target) && !isArrayLiteralExpression(target)) return;
    for (const { name, path, key } of readAssignmentProperties(target)) {
      if (!properties.has(name)) properties.set(name, { source: node.right, path, key });
    }
  });
  return properties;
}

function indexedObject(node: Node) {
  if (!node.parent || !isLiteralTypeNode(node.parent) || node.parent.literal !== node) return;
  let index: Node = node.parent;
  while (index.parent && isParenthesizedTypeNode(index.parent)) index = index.parent;
  const access = index.parent;
  if (access && isIndexedAccessTypeNode(access) && access.indexType === index) return access.objectType;
}

export function renameBinding(
  checker: Checker, node: Node, assignments: ReturnType<typeof assignmentProperties>, declaration: Node,
) {
  const parent = node.parent;
  const member = memberSite(node);
  if (member) {
    const binding = checker.getPropertyOfType(checker.getTypeAtLocation(member.pattern), member.key);
    return { binding, preserveLocal: member.shorthand };
  }
  const assignment = assignments.get(node);
  if (assignment) {
    const binding = assignmentPropertyBinding(checker, assignment.source, assignment.path, assignment.key);
    if (!parent || !isShorthandPropertyAssignment(parent)) return { binding };
    const local = checker.getShorthandAssignmentValueSymbol(parent);
    return resolvesToDeclaration(checker, binding, declaration) || !resolvesToDeclaration(checker, local, declaration)
      ? { binding, preserveLocal: true }
      : { binding: local };
  }
  if (parent && isShorthandPropertyAssignment(parent) && parent.name === node) {
    return { binding: checker.getShorthandAssignmentValueSymbol(parent) };
  }
  const indexed = isStringLiteralLikeNode(node) && indexedObject(node);
  if (indexed) {
    return { binding: checker.getPropertyOfType(checker.getTypeFromTypeNode(indexed), node.text) };
  }
  const outer = outerExpression(node);
  if (outer.parent && isElementAccessExpression(outer.parent) && outer.parent.argumentExpression === outer) {
    const access = staticMemberAccess(outer.parent);
    const binding = checker.getSymbolAtLocation(node) ?? (access && findLiteralMemberBinding(checker, access));
    return { binding };
  }
  const specifier = parent && (isImportSpecifier(parent) || isExportSpecifier(parent)) ? parent : undefined;
  if (specifier && (specifier.propertyName ?? specifier.name) === node) {
    return { binding: moduleInput(checker, specifier) };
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
    if (!binding) return false;
    const cached = renamedSymbols.get(binding.id);
    if (cached !== undefined) return cached;
    renamedSymbols.set(binding.id, false);
    const changes = binding.declarations.some(handle => {
      const node = handle.resolve();
      if (node === declaration) return true;
      return binding.name === oldName && !!node && (isImportSpecifier(node) || isExportSpecifier(node))
        && !node.propertyName && changesName(moduleInput(checker, node));
    });
    renamedSymbols.set(binding.id, changes);
    return changes;
  }

  const sites: RenameSite[] = [];
  const assignments = assignmentProperties(source);
  walkTypeScriptNodes(source.statements, node => {
    if (!isIdentifier(node) && !isStringLiteralLikeNode(node)) return;
    if (node.text !== oldName && node.text !== newName) return;
    if (isStringLiteralLikeNode(node)) {
      const parent = outerExpression(node).parent;
      if (!memberSite(node) && !assignments.has(node) && !indexedObject(node) && (!parent ||
        (!isImportSpecifier(parent) && !isExportSpecifier(parent) && !isElementAccessExpression(parent)))) return;
    }

    const { binding, explicitAlias, preserveLocal } = renameBinding(checker, node, assignments, declaration);
    const offset = node.getStart(source);
    const length = node.end - offset;
    if (node.text === newName || explicitAlias || !changesName(binding)) {
      // Existing references that already resolve to the target must still reach it after renaming.
      const resolvesToTarget = resolvesToDeclaration(checker, binding, declaration);
      if (resolvesToTarget || node.text === newName) sites.push({ offset, length, resolvesToTarget });
      return;
    }

    const { parent } = node;
    const shorthand = !preserveLocal && parent && isShorthandPropertyAssignment(parent) && parent.name === node;
    // The computed key preserves an own property instead of invoking object literal prototype syntax.
    const key = node.text === "__proto__" ? '["__proto__"]' : node.getText(source);
    const prefix = shorthand ? key + ": " : "";
    const renamed = isStringLiteralLikeNode(node) ? JSON.stringify(newName) : newName;
    const replacement = preserveLocal ? `${renamed}: ${node.getText(source)}` : prefix + renamed;
    sites.push({ offset, length, replacement, referenceOffset: shorthand ? prefix.length : 0, resolvesToTarget: true });
  });
  return sites;
}
