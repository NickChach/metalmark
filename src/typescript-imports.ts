import { dirname, resolve } from "node:path";
import { SyntaxKind, type ExportDeclaration, type ImportDeclaration } from "typescript/ast";
import {
  isExportDeclaration, isImportDeclaration, isNamedExports, isNamedImports, isStringLiteralLikeNode,
} from "typescript/ast/is";
import type { Program } from "typescript/sync";
import type { DependencyRelationship, ImportEvidence } from "./dependency-graph.ts";
import { escapeIdComponent, relativeSourcePath } from "./source-identity.ts";
import type { TypeScriptDeclarationIndex } from "./typescript-declarations.ts";

interface FileNode {
  id: string;
  kind: "file";
  name: string;
  file: string;
}

interface PackageNode {
  id: string;
  kind: "package";
  name: string;
}

function fileNode(file: string): FileNode {
  return { id: `file:${escapeIdComponent(file)}`, kind: "file", name: file, file };
}

function packageName(specifier: string): string | undefined {
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

function importKind(statement: ImportDeclaration | ExportDeclaration): ImportEvidence["kind"] {
  if (isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (!clause) return "side-effect";
    if (clause.phaseModifier === SyntaxKind.TypeKeyword) return "type-only";
    const bindings = clause.namedBindings;
    if (!clause.name && bindings && isNamedImports(bindings)
      && bindings.elements.length && bindings.elements.every(element => element.isTypeOnly)) return "type-only";
    return "runtime";
  }
  if (statement.isTypeOnly) return "type-only";
  const bindings = statement.exportClause;
  return bindings && isNamedExports(bindings) && bindings.elements.length && bindings.elements.every(element => element.isTypeOnly)
    ? "type-only" : "runtime";
}

export function collectTypeScriptImports(program: Program, index: TypeScriptDeclarationIndex, projectDirectory: string) {
  const nodes = new Map<string, FileNode | PackageNode>();
  const relationships: DependencyRelationship[] = [];
  for (const { source, file } of index.sourceFiles()) {
    const importer = fileNode(file);
    for (const statement of source.statements) {
      if (!isImportDeclaration(statement) && !isExportDeclaration(statement)) continue;
      const specifierNode = statement.moduleSpecifier;
      if (!specifierNode || !isStringLiteralLikeNode(specifierNode)) continue;
      const specifier = specifierNode.text;
      const resolved = program.getResolvedModuleFromModuleSpecifier(specifierNode);
      let target: FileNode | PackageNode;
      let resolution: ImportEvidence["resolution"] = "typescript";
      if (resolved?.isExternalLibraryImport) {
        const name = packageName(specifier) ?? resolved.packageId?.name;
        if (!name) continue;
        target = { id: `package:${escapeIdComponent(name)}`, kind: "package", name };
      } else if (resolved?.resolvedFileName) {
        target = fileNode(relativeSourcePath(projectDirectory, resolved.resolvedFileName));
      } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
        // Bundlers can load literal assets that TypeScript leaves unresolved, such as CSS.
        target = fileNode(relativeSourcePath(projectDirectory, resolve(dirname(source.fileName), specifier)));
        resolution = "relative-path";
      } else {
        continue;
      }

      nodes.set(importer.id, importer);
      nodes.set(target.id, target);
      const { line, character } = source.getLineAndCharacterOfPosition(specifierNode.getStart(source));
      relationships.push({
        from: importer.id,
        kind: "IMPORTS",
        to: target.id,
        evidence: {
          file, line: line + 1, column: character + 1,
          import: { specifier, kind: importKind(statement), resolution },
        },
      });
    }
  }
  return { nodes: nodes.values(), relationships };
}
