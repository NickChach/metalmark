import {
  SyntaxKind, type ExportDeclaration, type ExportSpecifier, type ImportDeclaration, type Node, type SourceFile,
} from "typescript/ast";
import { isExportDeclaration, isExportSpecifier, isImportSpecifier } from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { ImportedBinding } from "./dependency-imports.ts";
import { isTypeOnlyReference } from "./type-only-reference.ts";

export function evaluatesModule(
  checker: Checker,
  source: SourceFile,
  statement: ImportDeclaration | ExportDeclaration,
  bindings: readonly (ImportedBinding | ExportSpecifier)[],
  verbatimModuleSyntax: boolean | undefined,
  keepsReference: (reference: Node) => boolean = () => true,
): boolean {
  const typeOnly = isExportDeclaration(statement) ? statement.isTypeOnly
    : statement.importClause?.phaseModifier === SyntaxKind.TypeKeyword;
  if (typeOnly) return false;
  // With verbatim emit an inline type-only list still leaves an empty import or export.
  if (verbatimModuleSyntax) return true;

  return bindings.some(element => {
    if (isExportSpecifier(element)) return !element.isTypeOnly;
    if ((isImportSpecifier(element) && element.isTypeOnly) || !element.name) return false;
    const binding = checker.getSymbolAtLocation(element.name);
    return !!binding && checker.getReferencesToSymbolInFile(source.fileName, binding).some(handle => {
      const reference = handle.resolve();
      return reference && reference.parent !== element && keepsReference(reference) && !isTypeOnlyReference(reference);
    });
  });
}
