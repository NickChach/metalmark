import { dirname, relative, resolve, sep } from "node:path";
import {
  SyntaxKind, type ImportClause, type ImportDeclaration, type ImportSpecifier, type NamespaceImport, type Node,
  type SourceFile,
} from "typescript/ast";
import {
  isExportDeclaration, isImportClause, isImportDeclaration, isImportSpecifier, isNamedExports, isNamedImports,
  isNamespaceImport, isStringLiteral,
} from "typescript/ast/is";
import { ModuleKind, ModuleResolutionKind, type Checker, type Program } from "typescript/sync";
import { resolveAlias } from "../analysis/syntax/typescript-bindings.ts";

function relativeSpecifier(from: SourceFile, to: string) {
  const name = relative(dirname(from.fileName), to).split(sep).join("/");
  return name.startsWith("../") ? name : "./" + name;
}

export function moduleSpecifierForMove(program: Program, from: SourceFile, to: SourceFile, previous = "") {
  const file = to.fileName;
  const extension = /\.[cm]?tsx?$/u.exec(file)?.[0];
  const options = program.getCompilerOptions();
  const nodeEsm = program.getSourceFileMetadata(from.fileName)?.impliedNodeFormat === ModuleKind.ESNext
    && (options.moduleResolution === ModuleResolutionKind.NodeNext || options.moduleResolution === ModuleResolutionKind.Node16
      || options.module === ModuleKind.NodeNext || options.module === ModuleKind.Node16);
  if (!extension) throw new Error("The coordinated move requires a TypeScript destination.");
  let target: string = file;
  if (!/\.[cm]?tsx?$/u.test(previous)) {
    const emitted = extension === ".mts" ? ".mjs" : extension === ".cts" ? ".cjs" : ".js";
    target = file.slice(0, -extension.length) + (nodeEsm || /\.[cm]?jsx?$/u.test(previous) ? emitted : "");
  }
  return JSON.stringify(relativeSpecifier(from, target));
}

function dependencyModule(statement: ImportDeclaration, origin: SourceFile, destination: SourceFile) {
  const specifier = statement.moduleSpecifier;
  if (!isStringLiteral(specifier) || statement.attributes) {
    throw new Error("Coordinated moves require ordinary static imports for the moved function’s dependencies.");
  }
  return JSON.stringify(/^\.\.?($|\/)/u.test(specifier.text)
    ? relativeSpecifier(destination, resolve(dirname(origin.fileName), specifier.text))
    : specifier.text);
}

export function copyDependencyImport(declaration: Node, origin: SourceFile, destination: SourceFile) {
  const clause = isImportSpecifier(declaration) ? declaration.parent?.parent
    : isNamespaceImport(declaration) ? declaration.parent
    : declaration;
  if (!clause || !isImportClause(clause) || !clause.parent || !isImportDeclaration(clause.parent)) return;
  if (clause.phaseModifier !== undefined && clause.phaseModifier !== SyntaxKind.TypeKeyword) {
    throw new Error("A coordinated move cannot copy a deferred import.");
  }
  const prefix = clause.phaseModifier === SyntaxKind.TypeKeyword ? "import type " : "import ";
  const specifier = dependencyModule(clause.parent, origin, destination);
  const statement = clause.parent;
  if (isImportSpecifier(declaration)) {
    return { statement, binding: declaration, text: `${prefix}{ ${declaration.getText(origin)} } from ${specifier};` };
  }
  if (isNamespaceImport(declaration)) {
    return { statement, binding: declaration, text: `${prefix}${declaration.getText(origin)} from ${specifier};` };
  }
  if (clause.name) return { statement, binding: clause, text: `${prefix}${clause.name.getText(origin)} from ${specifier};` };
}

export type ImportedBinding = ImportClause | ImportSpecifier | NamespaceImport;

export function removeMovedImportBindings(
  source: SourceFile, statement: ImportDeclaration, moved: ReadonlySet<ImportedBinding>,
) {
  const clause = statement.importClause;
  if (!clause) throw new Error("Expected an import with bindings.");
  const parts: string[] = [];
  if (clause.name && !moved.has(clause)) parts.push(clause.name.getText(source));
  const bindings = clause.namedBindings;
  if (bindings && isNamespaceImport(bindings) && !moved.has(bindings)) parts.push(bindings.getText(source));
  if (bindings && isNamedImports(bindings)) {
    const remaining = bindings.elements.filter(element => !moved.has(element));
    if (remaining.length) parts.push(`{ ${remaining.map(element => element.getText(source)).join(", ")} }`);
  }
  const originalTypeOnly = clause.phaseModifier === SyntaxKind.TypeKeyword || (!clause.name && bindings
    && isNamedImports(bindings) && bindings.elements.every(element => element.isTypeOnly));
  const module = statement.moduleSpecifier.getText(source);
  const prefix = clause.phaseModifier === SyntaxKind.TypeKeyword ? "import type " : "import ";
  const replacement = parts.length ? `${prefix}${parts.join(", ")} from ${module};`
    : originalTypeOnly ? "" : `import ${module};`;
  return { source, start: statement.getStart(source), end: statement.end, replacement };
}

export function rewiredNamedLinks(
  program: Program, checker: Checker, source: SourceFile, origin: SourceFile, destination: SourceFile, name: string,
) {
  const rewrites = [];
  for (const statement of source.statements) {
    if (!isImportDeclaration(statement) && !isExportDeclaration(statement)) continue;
    const module = statement.moduleSpecifier;
    if (!module || !isStringLiteral(module)) continue;
    const binding = resolveAlias(checker, checker.getSymbolAtLocation(module));
    if (!binding?.declarations.some(handle => {
      const declaration = handle.resolve();
      return declaration?.kind === SyntaxKind.SourceFile && declaration.getSourceFile() === origin;
    })) continue;

    const clause = isImportDeclaration(statement) ? statement.importClause : undefined;
    const imports = clause?.namedBindings;
    const exports = isExportDeclaration(statement) ? statement.exportClause : undefined;
    const bindings = imports && isNamedImports(imports) ? imports : exports && isNamedExports(exports) ? exports : undefined;
    if (!bindings) continue;
    const moved = bindings.elements.filter(element => (element.propertyName ?? element.name).text === name);
    if (!moved.length) continue;
    if (statement.attributes || (clause?.phaseModifier !== undefined && clause.phaseModifier !== SyntaxKind.TypeKeyword)) {
      throw new Error("A coordinated move cannot redirect attributed or deferred imports and re-exports.");
    }

    const remaining = bindings.elements.filter(element => !moved.includes(element));
    const specifier = moduleSpecifierForMove(program, source, destination, module.text);
    const start = statement.getStart(source);
    if (!remaining.length && !clause?.name) {
      rewrites.push({ edit: { source, start: module.getStart(source), end: module.end, replacement: specifier },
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
    const replacement = `${original}${otherBindings}${from}\n${prefix}{ ${newBindings} } from ${specifier};`;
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
  for (const statement of source.statements) {
    if (!isImportDeclaration(statement) && !isExportDeclaration(statement)) continue;
    const module = statement.moduleSpecifier;
    if (!module) continue;
    const binding = resolveAlias(checker, checker.getSymbolAtLocation(module));
    if (!binding?.declarations.some(handle => handle.resolve()?.getSourceFile() === destination)) continue;
    const bindings = isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
    if (!bindings || (!isNamedImports(bindings) && !isNamedExports(bindings))) continue;
    const candidates = bindings.elements.filter(element => (element.propertyName ?? element.name).text === name
      && resolveAlias(checker, checker.getSymbolAtLocation(element.name))
        ?.declarations.some(handle => handle.resolve() === moved));
    for (const link of describeLinks(statement, candidates)) {
      const position = remaining.indexOf(link);
      if (position !== -1) remaining.splice(position, 1);
    }
  }
  if (remaining.length) throw new Error(`The coordinated move could not redirect a link in ${source.fileName}.`);
}
