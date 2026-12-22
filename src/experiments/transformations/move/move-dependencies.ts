import { dirname } from "node:path";
import { SyntaxKind, type FunctionDeclaration, type ImportDeclaration, type Node, type SourceFile } from "typescript/ast";
import {
  isCallExpression, isIdentifier, isImportTypeNode, isMetaProperty, isShorthandPropertyAssignment,
} from "typescript/ast/is";
import { SymbolFlags, type Checker, type Symbol } from "typescript/sync";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../../../analysis/syntax/typescript-ast.ts";
import { requireBinding } from "../../../analysis/syntax/require-binding.ts";
import { resolveAlias } from "../../../analysis/syntax/typescript-bindings.ts";
import { copyDependencyImport, readImportBinding, removeMovedImportBindings, type ImportedBinding } from "./dependency-imports.ts";
import { isTypeOnlyReference } from "./type-only-reference.ts";

const symbolMeaning = SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace | SymbolFlags.Alias;

function isModuleRelativeImport(checker: Checker, node: Node): boolean {
  if (isImportTypeNode(node)) return true;
  if (!isCallExpression(node)) return false;
  const callee = unwrapExpression(node.expression);
  if (callee.kind === SyntaxKind.ImportKeyword) return true;
  const member = staticMemberAccess(callee);
  const binding = requireBinding(checker, member?.key === "resolve" ? unwrapExpression(member.receiver) : callee);
  return binding !== undefined && binding !== "local";
}

function bindingAt(checker: Checker, node: Node) {
  const parent = node.parent;
  return parent && isShorthandPropertyAssignment(parent) && parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(parent)
    : checker.getSymbolAtLocation(node);
}

function declarationKeys(checker: Checker, binding: Symbol | undefined) {
  return resolveAlias(checker, binding)?.declarations.flatMap(handle => {
    const declaration = handle.resolve();
    if (!declaration) return [];
    const source = declaration.getSourceFile();
    return [JSON.stringify([source.fileName, declaration.kind, declaration.getText(source)])];
  }).sort().join("\n") ?? "";
}

export function findDestinationBinding(checker: Checker, destination: SourceFile, name: string) {
  const local = checker.resolveName(name, symbolMeaning, destination, true);
  if (local) return local;
  const global = checker.resolveName(name, symbolMeaning, destination);
  if (!global) return;
  let used = false;
  walkTypeScriptNodes(destination.statements, node => {
    if (used) return [];
    if (isIdentifier(node) && node.text === name && bindingAt(checker, node)?.id === global.id) used = true;
  });
  return used ? global : undefined;
}

interface LexicalDependency {
  name: string;
  binding: Symbol;
  declaration: Node;
}

function discoverDependencies(checker: Checker, source: SourceFile, destination: SourceFile, node: FunctionDeclaration) {
  const start = node.getStart(source);
  const references = new Map<number, string>();
  const lexical = new Map<number, LexicalDependency>();
  const crossDirectory = dirname(source.fileName) !== dirname(destination.fileName);
  const insideFunction = (reference: Node) => reference.pos >= node.pos && reference.end <= node.end;

  walkTypeScriptNodes([node], child => {
    if (isMetaProperty(child) && child.keywordToken === SyntaxKind.ImportKeyword) {
      throw new Error("A coordinated move cannot relocate import.meta to another module.");
    }
    if (crossDirectory && isModuleRelativeImport(checker, child)) {
      throw new Error("A coordinated move across directories cannot relocate imports inside the function.");
    }

    if (!isIdentifier(child)) return;
    const binding = bindingAt(checker, child);
    if ((child.text === "__filename" || (child.text === "__dirname" && crossDirectory))
      && checker.resolveName(child.text, symbolMeaning, child)?.id === binding?.id
      && binding?.declarations.some(handle => {
        const declaration = handle.resolve();
        return declaration && declaration.getSourceFile().isDeclarationFile;
      })) {
      throw new Error(`A coordinated move cannot relocate the CommonJS global "${child.text}".`);
    }
    if (!binding?.declarations.length) return;
    const declaration = binding.declarations[0].resolve();
    if (!declaration) return;
    if (declaration.getSourceFile() === source && insideFunction(declaration)) return;

    references.set(child.getStart(source) - start, declarationKeys(checker, binding));
    if (declaration.getSourceFile() !== source) return;
    if (checker.resolveName(child.text, symbolMeaning, child)?.id !== binding.id) return;
    if (!lexical.has(binding.id)) lexical.set(binding.id, { name: child.text, binding, declaration });
  });
  return { references, dependencies: lexical.values(), insideFunction };
}

function reconcileImports(
  checker: Checker, source: SourceFile, destination: SourceFile, toOrigin: string,
  dependencies: Iterable<LexicalDependency>, insideFunction: (reference: Node) => boolean,
) {
  const module = checker.getSymbolAtLocation(source);
  const localImports = new Set<string>();
  const unusedAfterMove = new Map<ImportDeclaration, Set<ImportedBinding>>();
  const upgraded = new Map<ImportDeclaration, Map<ImportedBinding, string>>();
  for (const { name, binding, declaration } of dependencies) {
    const dependency = copyDependencyImport(declaration, source, destination);
    const target = resolveAlias(checker, binding);
    const exported = !dependency && module && checker.getExportsOfModule(module)
      .find(candidate => resolveAlias(checker, candidate)?.id === target?.id);
    if (!dependency && !exported) {
      throw new Error(`The moved function depends on "${name}", which is private to the original module.`);
    }

    const typeOnly = dependency?.typeOnly ?? !(binding.flags & SymbolFlags.Value);
    const exportName = exported && (exported.name === name ? name : `${JSON.stringify(exported.name)} as ${name}`);
    const importText = dependency?.text ?? `import ${typeOnly ? "type " : ""}{ ${exportName} } from ${toOrigin};`;
    let references: (Node | undefined)[] | undefined;
    const sourceReferences = () => references ??= checker.getReferencesToSymbolInFile(source.fileName, binding)
      .map(handle => handle.resolve());
    const collision = findDestinationBinding(checker, destination, name);
    if (collision) {
      if (declarationKeys(checker, collision) !== declarationKeys(checker, binding)) {
        throw new Error(`The destination already binds "${name}" to a different declaration.`);
      }
      const declaration = collision.declarations[0]?.resolve();
      const upgrade = declaration && readImportBinding(declaration);
      if (upgrade?.typeOnly && !typeOnly && sourceReferences().some(reference =>
        reference && insideFunction(reference) && !isTypeOnlyReference(reference)
      )) {
        // Use the origin's value import. A destination type alias can come through a type-only barrel.
        const bindings = upgraded.get(upgrade.statement) ?? new Map<ImportedBinding, string>();
        bindings.set(upgrade.binding, importText);
        upgraded.set(upgrade.statement, bindings);
      }
    } else {
      localImports.add(importText);
    }

    if (dependency) {
      const { statement } = dependency;
      const usedElsewhere = sourceReferences().some(reference => !reference || (!insideFunction(reference)
        && (reference.pos < statement.pos || reference.end > statement.end)));
      // Even if every binding stays, the last runtime reference may be moving.
      const bindings = unusedAfterMove.get(statement) ?? new Set<ImportedBinding>();
      if (!usedElsewhere) bindings.add(dependency.binding);
      unusedAfterMove.set(statement, bindings);
    }
  }
  return { imports: [...localImports], unusedAfterMove, upgraded };
}

function importEdits(
  checker: Checker, source: SourceFile, destination: SourceFile, verbatimModuleSyntax: boolean | undefined,
  { unusedAfterMove, upgraded }: ReturnType<typeof reconcileImports>, insideFunction: (reference: Node) => boolean,
) {
  return [
    ...[...unusedAfterMove].flatMap(([statement, moved]) => {
      const edit = removeMovedImportBindings(source, statement, moved, checker, verbatimModuleSyntax,
        reference => !insideFunction(reference));
      return edit.replacement === statement.getText(source) ? [] : [edit];
    }),
    ...[...upgraded].map(([statement, bindings]) => {
      const edit = removeMovedImportBindings(destination, statement, new Set(bindings.keys()), checker, verbatimModuleSyntax);
      return { ...edit, replacement: [edit.replacement, ...bindings.values()].filter(Boolean).join("\n") };
    }),
  ];
}

export function collectMovedDependencies(
  checker: Checker, source: SourceFile, destination: SourceFile, node: FunctionDeclaration, toOrigin: string,
  verbatimModuleSyntax: boolean | undefined,
) {
  const { references, dependencies, insideFunction } = discoverDependencies(checker, source, destination, node);
  const plan = reconcileImports(checker, source, destination, toOrigin, dependencies, insideFunction);
  const edits = importEdits(checker, source, destination, verbatimModuleSyntax, plan, insideFunction);
  return { imports: plan.imports, references, edits };
}

export function verifyMovedReferences(
  checker: Checker, moved: FunctionDeclaration, name: string, references: ReadonlyMap<number, string>,
): void {
  const destination = moved.getSourceFile();
  const declarationStart = moved.getStart(destination);
  const remaining = new Map(references);
  walkTypeScriptNodes([moved], candidate => {
    if (!isIdentifier(candidate)) return;
    const offset = candidate.getStart(destination) - declarationStart;
    const expected = remaining.get(offset);
    if (expected === undefined) return;
    if (declarationKeys(checker, bindingAt(checker, candidate)) !== expected) {
      throw new Error(`The coordinated move changes the binding of "${candidate.text}" inside "${name}".`);
    }
    remaining.delete(offset);
  });
  if (remaining.size) throw new Error(`The coordinated move changes references inside "${name}".`);
}
