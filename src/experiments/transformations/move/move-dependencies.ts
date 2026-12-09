import { dirname } from "node:path";
import { SyntaxKind, type FunctionDeclaration, type ImportDeclaration, type Node, type SourceFile } from "typescript/ast";
import {
  isCallExpression, isIdentifier, isImportTypeNode, isMetaProperty, isShorthandPropertyAssignment,
} from "typescript/ast/is";
import { SymbolFlags, type Checker, type Symbol } from "typescript/sync";
import { walkTypeScriptNodes } from "../../../analysis/syntax/typescript-ast.ts";
import { resolveAlias } from "../../../analysis/syntax/typescript-bindings.ts";
import { copyDependencyImport, removeMovedImportBindings, type ImportedBinding } from "./dependency-imports.ts";

const symbolMeaning = SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace | SymbolFlags.Alias;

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

export function collectMovedDependencies(
  checker: Checker, source: SourceFile, destination: SourceFile, node: FunctionDeclaration, toOrigin: string,
) {
  const start = node.getStart(source);
  const localImports = new Set<string>();
  const references = new Map<number, string>();
  const module = checker.getSymbolAtLocation(source);
  const lexical = new Set<number>();
  const unusedAfterMove = new Map<ImportDeclaration, Set<ImportedBinding>>();

  walkTypeScriptNodes([node], child => {
    if (dirname(source.fileName) !== dirname(destination.fileName) && (
      isImportTypeNode(child) || isMetaProperty(child)
      || (isCallExpression(child) && (child.expression.kind === SyntaxKind.ImportKeyword
        || (isIdentifier(child.expression) && child.expression.text === "require")))
    )) throw new Error("A coordinated move across directories cannot relocate imports or module metadata inside the function.");

    if (!isIdentifier(child)) return;
    const binding = bindingAt(checker, child);
    if ((child.text === "__filename" || (child.text === "__dirname" && dirname(source.fileName) !== dirname(destination.fileName)))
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
    if (declaration.getSourceFile() === source && declaration.pos >= node.pos && declaration.end <= node.end) return;

    references.set(child.getStart(source) - start, declarationKeys(checker, binding));
    if (declaration.getSourceFile() !== source) return;
    if (checker.resolveName(child.text, symbolMeaning, child)?.id !== binding.id) return;
    if (lexical.has(binding.id)) return;
    lexical.add(binding.id);

    const dependency = copyDependencyImport(declaration, source, destination);
    const target = resolveAlias(checker, binding);
    const exported = !dependency && module && checker.getExportsOfModule(module)
      .find(candidate => resolveAlias(checker, candidate)?.id === target?.id);
    if (!dependency && !exported) {
      throw new Error(`The moved function depends on "${child.text}", which is private to the original module.`);
    }

    const collision = findDestinationBinding(checker, destination, child.text);
    if (collision) {
      if (declarationKeys(checker, collision) !== declarationKeys(checker, binding)) {
        throw new Error(`The destination already binds "${child.text}" to a different declaration.`);
      }
    }

    if (dependency) {
      if (!collision) localImports.add(dependency.text);
      const { statement } = dependency;
      const usedElsewhere = checker.getReferencesToSymbolInFile(source.fileName, binding).some(handle => {
        const reference = handle.resolve();
        return !reference || ![node, statement].some(owner => reference.pos >= owner.pos && reference.end <= owner.end);
      });
      if (!usedElsewhere) {
        const bindings = unusedAfterMove.get(statement) ?? new Set<ImportedBinding>();
        bindings.add(dependency.binding);
        unusedAfterMove.set(statement, bindings);
      }
      return;
    }
    if (exported && !collision) {
      const exportName = exported.name === child.text ? child.text : `${JSON.stringify(exported.name)} as ${child.text}`;
      const typeOnly = !(binding.flags & SymbolFlags.Value) ? "type " : "";
      localImports.add(`import ${typeOnly}{ ${exportName} } from ${toOrigin};`);
    }
  });
  const removals = [...unusedAfterMove].map(([statement, moved]) => removeMovedImportBindings(source, statement, moved));
  return { imports: [...localImports], references, removals };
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
