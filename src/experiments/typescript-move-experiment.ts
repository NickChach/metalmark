import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  ScriptKind, SyntaxKind, type FunctionDeclaration, type ImportDeclaration, type Node, type SourceFile,
} from "typescript/ast";
import {
  isCallExpression, isFunctionDeclaration, isIdentifier, isImportTypeNode, isMetaProperty, isShorthandPropertyAssignment,
} from "typescript/ast/is";
import { isExternalModule } from "typescript/ast/utils";
import { SymbolFlags, type Checker, type Symbol } from "typescript/sync";
import { walkTypeScriptNodes } from "../analysis/syntax/typescript-ast.ts";
import { resolveAlias } from "../analysis/syntax/typescript-bindings.ts";
import type { TypeScriptProjectContext } from "../project/typescript-project.ts";
import {
  checkRewiredNamedLinks, copyDependencyImport, moduleSpecifierForMove, removeMovedImportBindings, rewiredNamedLinks,
  type ImportedBinding,
} from "./typescript-move-imports.ts";
import type { TransformationMode } from "./typescript-rename-experiment.ts";
import { runSourceTransformation, type SourceEdit } from "./typescript-source-edits.ts";
import { findFunction } from "./typescript-transformation-targets.ts";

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

function destinationBinding(checker: Checker, destination: SourceFile, name: string) {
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

function movedDependencies(checker: Checker, source: SourceFile, destination: SourceFile, node: FunctionDeclaration, toOrigin: string) {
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

    const collision = destinationBinding(checker, destination, child.text);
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

function findDestination(context: TypeScriptProjectContext, file: string) {
  const path = resolve(dirname(context.configPath), file);
  const destination = context.sourceFiles.includes(path) ? context.project.program.getSourceFile(path) : undefined;
  if (!destination || destination.isDeclarationFile
    || (destination.scriptKind !== ScriptKind.TS && destination.scriptKind !== ScriptKind.TSX)
    || !isExternalModule(destination)) {
    throw new Error("--move-to requires an existing TypeScript module in the selected project.");
  }
  return destination;
}

export function moveTypeScriptFunction(
  configFile: string, symbolId: string, destinationFile: string, mode: TransformationMode,
) {
  if (!destinationFile.trim()) throw new Error("--move-to requires a destination file.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    if (!node.name || !node.body || !isExternalModule(source)
      || !node.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)
      || node.modifiers.some(({ kind }) => kind === SyntaxKind.DefaultKeyword)) {
      throw new Error("Move requires a named function with a body and a direct named export.");
    }
    const destination = findDestination(context, destinationFile);
    const originPath = source.fileName;
    const destinationPath = destination.fileName;
    if (realpathSync.native(originPath) === realpathSync.native(destinationPath)) {
      throw new Error("Choose a destination different from the original module.");
    }

    const name = node.name.text;
    const { checker, program } = context.project;
    const destinationModule = checker.getSymbolAtLocation(destination);
    if (mode === "coordinated" && (destinationBinding(checker, destination, name)
      || (destinationModule && checker.getMemberInModuleExports(destinationModule, name)))) {
      throw new Error(`The destination already declares, imports, or exports "${name}".`);
    }

    const edits: SourceEdit[] = [];
    let forwarding = "";
    let dependencyImports: string[] = [];
    let references = new Map<number, string>();
    const redirected = new Map<string, string[]>();
    if (mode === "coordinated") {
      const toOrigin = moduleSpecifierForMove(program, destination, source);
      const toDestination = moduleSpecifierForMove(program, source, destination);
      const dependencies = movedDependencies(checker, source, destination, node, toOrigin);
      ({ imports: dependencyImports, references } = dependencies);
      edits.push(...dependencies.removals);
      forwarding = `import { ${name} } from ${toDestination};\nexport { ${name} };`;
      for (const path of context.sourceFiles) {
        const file = program.getSourceFile(path);
        if (!file) continue;
        const rewrites = rewiredNamedLinks(program, checker, file, source, destination, name);
        if (path === destinationPath && rewrites.length) {
          throw new Error("The destination already imports or re-exports the function under another name.");
        }
        if (rewrites.length) {
          redirected.set(path, rewrites.flatMap(({ links }) => links));
          edits.push(...rewrites.map(({ edit }) => edit));
        }
      }
    }

    // Separate the insertion even when the last statement has no terminator or ends in a line comment.
    const start = node.getStart(source, true);
    const text = source.text.slice(start, node.end);
    const prefix = "\n\n" + (dependencyImports.length ? dependencyImports.join("\n") + "\n\n" : "");
    const insertion = destination.text.length;
    edits.push(
      { source, start, end: node.end, replacement: forwarding },
      { source: destination, start: insertion, end: insertion, replacement: prefix + text + "\n" },
    );
    const declarationStart = insertion + prefix.length + node.getStart(source) - start;
    if (mode === "isolated") return { edits };

    return {
      edits,
      validate({ project: { checker, program } }) {
        const destination = program.getSourceFile(destinationPath);
        const moved = destination?.statements.filter(isFunctionDeclaration).find(statement =>
          statement.getStart(destination) === declarationStart && statement.name?.text === name);
        if (!destination || !moved) throw new Error("The coordinated move did not produce the expected declaration.");

        const origin = program.getSourceFile(originPath);
        for (const file of [destination, origin]) {
          const module = file && checker.getSymbolAtLocation(file);
          const exported = module && checker.getMemberInModuleExports(module, name);
          if (!resolveAlias(checker, exported)?.declarations.some(handle => handle.resolve() === moved)) {
            throw new Error(`The coordinated move could not resolve "${name}" through ${file?.fileName ?? originPath}.`);
          }
        }
        for (const [path, links] of redirected) {
          const source = program.getSourceFile(path);
          if (!source) throw new Error(`The edited project could not load ${path}.`);
          checkRewiredNamedLinks(checker, source, destination, moved, name, links);
        }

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
      },
    };
  });

  return { ...report, operation: "move", symbolId, destination: destinationFile, mode };
}
