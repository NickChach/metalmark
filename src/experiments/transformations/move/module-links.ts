import { SyntaxKind, type Expression, type ImportSpecifier, type Node, type SourceFile } from "typescript/ast";
import {
  isExportDeclaration, isImportDeclaration, isImportSpecifier, isNamedExports, isNamedImports, isStringLiteral,
} from "typescript/ast/is";
import type { Checker, Program } from "typescript/sync";
import { resolveAlias, resolvesToDeclaration } from "../../../analysis/syntax/typescript-bindings.ts";
import { moduleSpecifierForMove } from "./module-specifiers.ts";
import { isTypeOnlyReference } from "./type-only-reference.ts";

function* namedModuleLinks(source: SourceFile, name: string) {
  for (const statement of source.statements) {
    if (!isImportDeclaration(statement) && !isExportDeclaration(statement)) continue;
    const module = statement.moduleSpecifier;
    if (!module) continue;
    const clause = isImportDeclaration(statement) ? statement.importClause : undefined;
    const bindings = isExportDeclaration(statement) ? statement.exportClause : clause?.namedBindings;
    if (!bindings || (!isNamedImports(bindings) && !isNamedExports(bindings))) continue;
    const matching = bindings.elements.filter(element => (element.propertyName ?? element.name).text === name);
    if (matching.length) yield { statement, module, clause, bindings, matching };
  }
}

function moduleDeclarations(checker: Checker, module: Expression) {
  return resolveAlias(checker, checker.getSymbolAtLocation(module))?.declarations ?? [];
}

function importsValue(checker: Checker, source: SourceFile, element: ImportSpecifier) {
  const binding = checker.getSymbolAtLocation(element.name);
  return binding && checker.getReferencesToSymbolInFile(source.fileName, binding).some(handle => {
    const reference = handle.resolve();
    return reference && reference.parent !== element && !isTypeOnlyReference(reference);
  });
}

export function rewiredNamedLinks(
  program: Program, checker: Checker, source: SourceFile, origin: SourceFile, destination: SourceFile, name: string,
) {
  const rewrites = [];
  for (const { statement, module, clause, bindings, matching: moved } of namedModuleLinks(source, name)) {
    if (!isStringLiteral(module) || !moduleDeclarations(checker, module).some(handle => {
      const declaration = handle.resolve();
      return declaration?.kind === SyntaxKind.SourceFile && declaration.getSourceFile() === origin;
    })) continue;
    if (statement.attributes || (clause?.phaseModifier !== undefined && clause.phaseModifier !== SyntaxKind.TypeKeyword)) {
      throw new Error("A coordinated move cannot redirect attributed or deferred imports and re-exports.");
    }

    const remaining = bindings.elements.filter(element => !moved.includes(element));
    const specifier = moduleSpecifierForMove(program, source, destination, module.text);
    const start = statement.getStart(source);
    // Keep the origin in evaluation order even if the remaining imports are erased.
    const preserveOrigin = !(isExportDeclaration(statement) ? statement.isTypeOnly : clause?.phaseModifier === SyntaxKind.TypeKeyword)
      && (program.getCompilerOptions().verbatimModuleSyntax || moved.some(element =>
        !element.isTypeOnly && (!isImportSpecifier(element) || importsValue(checker, source, element))));
    const sideEffect = preserveOrigin ? `import ${module.getText(source)};\n` : "";
    if (!remaining.length && !clause?.name) {
      const rewrite = source.text.slice(start, module.getStart(source)) + specifier + source.text.slice(module.end, statement.end);
      rewrites.push({ edit: { source, start, end: statement.end, replacement: sideEffect + rewrite },
        links: describeLinks(statement, moved) });
      continue;
    }
    const original = source.text.slice(start, clause?.name && !remaining.length ? clause.name.end : bindings.getStart(source));
    const otherBindings = remaining.length ? `{ ${remaining.map(element => element.getText(source)).join(", ")} }` : "";
    const from = source.text.slice(bindings.end, statement.end);
    const prefix = isExportDeclaration(statement)
      ? statement.isTypeOnly ? "export type " : "export "
      : clause?.phaseModifier === SyntaxKind.TypeKeyword ? "import type " : "import ";
    const newBindings = moved.map(element => element.getText(source)).join(", ");
    const replacement = `${sideEffect}${original}${otherBindings}${from}\n${prefix}{ ${newBindings} } from ${specifier};`;
    rewrites.push({ edit: { source, start, end: statement.end, replacement }, links: describeLinks(statement, moved) });
  }
  return rewrites;
}

function describeLinks(statement: Node, elements: readonly { name: { text: string } }[]) {
  const kind = isImportDeclaration(statement) ? "import" : "export";
  return elements.map(({ name }) => `${kind}:${name.text}`);
}

export function checkRewiredNamedLinks(
  checker: Checker, source: SourceFile, destination: SourceFile, moved: Node, name: string, links: readonly string[],
) {
  const remaining = [...links];
  for (const { statement, module, matching } of namedModuleLinks(source, name)) {
    if (!moduleDeclarations(checker, module).some(handle => handle.resolve()?.getSourceFile() === destination)) continue;
    const candidates = matching.filter(element => resolvesToDeclaration(checker, checker.getSymbolAtLocation(element.name), moved));
    for (const link of describeLinks(statement, candidates)) {
      const position = remaining.indexOf(link);
      if (position !== -1) remaining.splice(position, 1);
    }
  }
  if (remaining.length) throw new Error(`The coordinated move could not redirect a link in ${source.fileName}.`);
}
