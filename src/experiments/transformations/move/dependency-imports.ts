import { dirname, resolve } from "node:path";
import { SyntaxKind, type ImportClause, type ImportDeclaration, type ImportSpecifier, type NamespaceImport, type Node, type SourceFile } from "typescript/ast";
import { isImportClause, isImportDeclaration, isImportSpecifier, isNamedImports, isNamespaceImport, isStringLiteral } from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import { evaluatesModule } from "./module-evaluation.ts";
import { relativeSpecifier } from "./module-specifiers.ts";

function dependencyModule(statement: ImportDeclaration, origin: SourceFile, destination: SourceFile) {
  const specifier = statement.moduleSpecifier;
  if (!isStringLiteral(specifier) || statement.attributes) {
    throw new Error("Coordinated moves require ordinary static imports for the moved function’s dependencies.");
  }
  return JSON.stringify(/^\.\.?($|\/)/u.test(specifier.text)
    ? relativeSpecifier(destination, resolve(dirname(origin.fileName), specifier.text))
    : specifier.text);
}

export function readImportBinding(declaration: Node) {
  const clause = isImportSpecifier(declaration) ? declaration.parent?.parent
    : isNamespaceImport(declaration) ? declaration.parent
    : declaration;
  if (clause && isImportClause(clause) && clause.parent && isImportDeclaration(clause.parent)) {
    const binding = isImportSpecifier(declaration) || isNamespaceImport(declaration) ? declaration : clause;
    const typeOnly = clause.phaseModifier === SyntaxKind.TypeKeyword || (isImportSpecifier(binding) && binding.isTypeOnly);
    return { clause, statement: clause.parent, binding, typeOnly };
  }
}

export function copyDependencyImport(declaration: Node, origin: SourceFile, destination: SourceFile) {
  const imported = readImportBinding(declaration);
  if (!imported) return;
  const { clause, statement, binding } = imported;
  if (clause.phaseModifier !== undefined && clause.phaseModifier !== SyntaxKind.TypeKeyword) {
    throw new Error("A coordinated move cannot copy a deferred import.");
  }
  const prefix = clause.phaseModifier === SyntaxKind.TypeKeyword ? "import type " : "import ";
  const specifier = dependencyModule(statement, origin, destination);
  if (isImportSpecifier(binding)) {
    return { ...imported, text: `${prefix}{ ${binding.getText(origin)} } from ${specifier};` };
  }
  if (isNamespaceImport(binding)) {
    return { ...imported, text: `${prefix}${binding.getText(origin)} from ${specifier};` };
  }
  if (clause.name) return { ...imported, text: `${prefix}${clause.name.getText(origin)} from ${specifier};` };
}

export type ImportedBinding = ImportClause | ImportSpecifier | NamespaceImport;

export function removeMovedImportBindings(
  source: SourceFile, statement: ImportDeclaration, moved: ReadonlySet<ImportedBinding>,
  checker: Checker, verbatimModuleSyntax: boolean | undefined, keepsReference?: (reference: Node) => boolean,
) {
  const clause = statement.importClause;
  if (!clause) throw new Error("Expected an import with bindings.");
  const parts: string[] = [];
  const kept: ImportedBinding[] = [];
  if (clause.name && !moved.has(clause)) {
    parts.push(clause.name.getText(source));
    kept.push(clause);
  }
  const bindings = clause.namedBindings;
  if (bindings && isNamespaceImport(bindings) && !moved.has(bindings)) {
    parts.push(bindings.getText(source));
    kept.push(bindings);
  }
  if (bindings && isNamedImports(bindings)) {
    const remaining = bindings.elements.filter(element => !moved.has(element));
    if (remaining.length) parts.push(`{ ${remaining.map(element => element.getText(source)).join(", ")} }`);
    kept.push(...remaining);
  }
  const module = statement.moduleSpecifier.getText(source);
  const prefix = clause.phaseModifier === SyntaxKind.TypeKeyword ? "import type " : "import ";
  const keptImport = !moved.size ? statement.getText(source) : parts.length ? `${prefix}${parts.join(", ")} from ${module};` : "";
  const stillEvaluates = kept.length > 0 && evaluatesModule(checker, source, statement, kept, verbatimModuleSyntax, keepsReference);
  const preserveEvaluation = !stillEvaluates && evaluatesModule(checker, source, statement, [...moved, ...kept], verbatimModuleSyntax);
  const replacement = preserveEvaluation ? [`import ${module};`, keptImport].filter(Boolean).join("\n") : keptImport;
  return { source, start: statement.getStart(source), end: statement.end, replacement };
}
