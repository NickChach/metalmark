import { dirname } from "node:path";
import { SyntaxKind, type ImportDeclaration, type StringLiteralLikeNode } from "typescript/ast";
import { isNamedImports } from "typescript/ast/is";
import type { ResolutionMode } from "typescript/sync";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";

// Wrapped literals and require calls may be absent from the compiler's resolution cache.
export function resolveLiteralModule(context: TypeScriptProjectContext, literal: StringLiteralLikeNode, mode: ResolutionMode) {
  const { fileName } = literal.getSourceFile();
  return context.project.program.getResolvedModule(fileName, literal.text, mode)
    ?? context.resolveModule(literal.text, dirname(fileName), mode);
}

/** Classify the written bindings, independent of the compiler's emit settings. */
export function isTypeOnlyImport({ importClause }: ImportDeclaration): boolean {
  if (!importClause) return false;
  if (importClause.phaseModifier === SyntaxKind.TypeKeyword) return true;
  const bindings = importClause.namedBindings;
  return !importClause.name && !!bindings && isNamedImports(bindings)
    && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly);
}
