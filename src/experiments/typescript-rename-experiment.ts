import { type Node, type SourceFile } from "typescript/ast";
import {
  isElementAccessExpression, isExportDeclaration, isExportSpecifier, isFunctionDeclaration, isIdentifier,
  isImportDeclaration, isImportSpecifier, isShorthandPropertyAssignment, isStringLiteral,
} from "typescript/ast/is";
import { isIdentifierText } from "typescript/ast/scanner";
import type { Checker, Symbol } from "typescript/sync";
import { staticMemberAccess, walkTypeScriptNodes } from "../analysis/syntax/typescript-ast.ts";
import { findLiteralMemberBinding, resolveAlias } from "../analysis/syntax/typescript-bindings.ts";
import { findFunction } from "./typescript-transformation-targets.ts";
import { runSourceTransformation, type SourceEdit } from "./typescript-source-edits.ts";

export type TransformationMode = "isolated" | "coordinated";

function resolvesTo(checker: Checker, binding: Symbol | undefined, declaration: Node) {
  return resolveAlias(checker, binding)?.declarations.some(handle => handle.resolve() === declaration) ?? false;
}

function referenceBinding(checker: Checker, node: Node) {
  const parent = node.parent;
  if (parent && isShorthandPropertyAssignment(parent) && parent.name === node) {
    return checker.getShorthandAssignmentValueSymbol(parent);
  }
  if (parent && isElementAccessExpression(parent) && parent.argumentExpression === node) {
    const access = staticMemberAccess(parent);
    return checker.getSymbolAtLocation(node) ?? (access && findLiteralMemberBinding(checker, access));
  }
  return checker.getSymbolAtLocation(node);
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

interface RenameSite {
  offset: number;
  length: number;
  replacement?: string;
  // A shorthand object key keeps its name, while its inserted value is renamed.
  referenceOffset?: number;
  resolvesToTarget: boolean;
}

function renameSites(source: SourceFile, checker: Checker, declaration: Node, oldName: string, newName: string) {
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

    const { parent } = node;
    const isSpecifier = parent && (isImportSpecifier(parent) || isExportSpecifier(parent));
    const input = isSpecifier && (parent.propertyName ?? parent.name) === node;
    const binding = input ? moduleInput(checker, parent) : referenceBinding(checker, node);
    const offset = node.getStart(source);
    const length = node.end - offset;
    if (node.text === newName || (isSpecifier && !input) || !changesName(binding)) {
      // Existing references that already resolve to the target must still reach it after renaming.
      const resolvesToTarget = resolvesTo(checker, binding, declaration);
      if (resolvesToTarget || node.text === newName) sites.push({ offset, length, resolvesToTarget });
      return;
    }

    const shorthand = parent && isShorthandPropertyAssignment(parent) && parent.name === node;
    // The computed key preserves an own property instead of invoking object literal prototype syntax.
    const key = node.text === "__proto__" ? '["__proto__"]' : node.getText(source);
    const prefix = shorthand ? key + ": " : isStringLiteral(node) ? '"' : "";
    const replacement = prefix + newName + (isStringLiteral(node) ? '"' : "");
    sites.push({ offset, length, replacement, referenceOffset: shorthand ? prefix.length : 0, resolvesToTarget: true });
  });
  return sites;
}

export function renameTypeScriptFunction(
  configFile: string, symbolId: string, newName: string, mode: TransformationMode,
) {
  if (!isIdentifierText(newName)) throw new Error("--rename requires a valid TypeScript identifier.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    if (!node.name) throw new Error("Rename requires a named function declaration.");

    const oldName = node.name.text;
    const declarationPath = source.fileName;
    const declarationOffset = node.name.getStart(source);
    const declarationEdit = { source, start: declarationOffset, end: node.name.end, replacement: newName };
    if (oldName === newName) return { edits: [] };

    const edits: SourceEdit[] = [];
    const expected = new Map<string, Map<number, boolean>>();
    const { program, checker } = context.project;
    let newDeclarationOffset = declarationOffset;
    if (mode === "isolated") {
      edits.push(declarationEdit);
    } else {
      for (const path of context.sourceFiles) {
        const file = program.getSourceFile(path);
        if (!file) continue;
        const sites = renameSites(file, checker, node, oldName, newName);
        if (path === declarationPath && !sites.some(site => site.offset === declarationOffset && site.replacement !== undefined)) {
          sites.push({ offset: declarationOffset, length: declarationEdit.end - declarationOffset,
            replacement: newName, resolvesToTarget: true });
        }
        let shift = 0;
        const checks = new Map<number, boolean>();
        for (const site of sites.sort((left, right) => left.offset - right.offset)) {
          if (path === declarationPath && site.offset === declarationOffset) newDeclarationOffset = site.offset + shift;
          checks.set(site.offset + shift + (site.referenceOffset ?? 0), site.resolvesToTarget);
          if (site.replacement === undefined) continue;
          edits.push({ source: file, start: site.offset, end: site.offset + site.length, replacement: site.replacement });
          shift += site.replacement.length - site.length;
        }
        if (checks.size) expected.set(path, checks);
      }
    }

    return {
      edits,
      validate({ project: { program, checker } }) {
        const file = program.getSourceFile(declarationPath);
        const renamed = file?.statements.find(statement => isFunctionDeclaration(statement)
          && statement.name?.getStart(file) === newDeclarationOffset && statement.name.text === newName);
        if (!renamed || program.getSyntacticDiagnostics(declarationPath).some(({ pos }) =>
          pos >= newDeclarationOffset && pos <= newDeclarationOffset + newName.length
        )) throw new Error("--rename must produce a valid function declaration.");

        for (const [path, checks] of expected) {
          const updated = program.getSourceFile(path);
          if (!updated) throw new Error(`The edited project could not load ${path}.`);
          const remaining = new Map(checks);
          walkTypeScriptNodes(updated.statements, candidate => {
            if (!isIdentifier(candidate) && !isStringLiteral(candidate)) return;
            const offset = candidate.getStart(updated);
            const shouldResolve = remaining.get(offset);
            if (shouldResolve === undefined) return;

            const { parent } = candidate;
            const isSpecifier = parent && (isImportSpecifier(parent) || isExportSpecifier(parent));
            const input = isSpecifier && (parent.propertyName ?? parent.name) === candidate;
            const binding = input ? moduleInput(checker, parent) : referenceBinding(checker, candidate);
            if (shouldResolve !== resolvesTo(checker, binding, renamed)
              || (shouldResolve && binding?.declarations.filter(handle => handle.resolve()).length !== 1)) {
              throw new Error(`Renaming to "${newName}" changes or conflicts with a binding in ${path}.`);
            }
            remaining.delete(offset);
          });
          if (remaining.size) throw new Error(`Renaming to "${newName}" changes a reference in ${path}.`);
        }
      },
    };
  });

  return { ...report, operation: "rename", symbolId, newName, mode };
}
