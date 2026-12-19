import { SyntaxKind, type ImportDeclaration } from "typescript/ast";
import { isNamedImports } from "typescript/ast/is";

/** Classify the written bindings, independent of the compiler's emit settings. */
export function isTypeOnlyImport({ importClause }: ImportDeclaration): boolean {
  if (!importClause) return false;
  if (importClause.phaseModifier === SyntaxKind.TypeKeyword) return true;
  const bindings = importClause.namedBindings;
  return !importClause.name && !!bindings && isNamedImports(bindings)
    && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly);
}
