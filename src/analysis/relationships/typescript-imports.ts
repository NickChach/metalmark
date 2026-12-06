import { dirname, resolve } from "node:path";
import {
  SyntaxKind, type ExportDeclaration, type Identifier, type ImportDeclaration, type SourceFile, type StringLiteralLikeNode,
} from "typescript/ast";
import {
  isCallExpression, isExportDeclaration, isExternalModuleReference, isIdentifier, isImportDeclaration,
  isImportEqualsDeclaration, isNamedExports, isNamedImports, isStringLiteralLikeNode,
} from "typescript/ast/is";
import { ModuleKind, type Checker, type Program, type ResolvedModule } from "typescript/sync";
import type { DependencyRelationship, ImportEvidence } from "../../graph/dependency-graph.ts";
import { escapeIdComponent, fileNode, relativeSourcePath, type FileNode } from "../../graph/source-identity.ts";
import { sourceLocation, unwrapExpression, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";

interface PackageNode {
  id: string;
  kind: "package";
  name: string;
}

interface ImportSite {
  specifierNode: StringLiteralLikeNode;
  kind: ImportEvidence["kind"];
  lookup: "module-specifier" | "require-call";
}

function packageName(specifier: string): string | undefined {
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

function resolvedPackageName(specifier: string, resolved: ResolvedModule): string | undefined {
  const requested = packageName(specifier);
  if (resolved.packageId) return requested ?? resolved.packageId.name;

  // Path mappings can resolve to node_modules without a package ID.
  const path = (resolved.originalPath ?? resolved.resolvedFileName).replaceAll("\\", "/");
  const boundary = "/node_modules/";
  const position = path.lastIndexOf(boundary);
  return (position === -1 ? undefined : packageName(path.slice(position + boundary.length))) ?? requested;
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

function isCommonJsRequire(name: Identifier, source: SourceFile, checker: Checker, program: Program): boolean {
  const format = program.getSourceFileMetadata(source.fileName)?.impliedNodeFormat;
  if (format === ModuleKind.ESNext || /\.m[jt]s$/iu.test(source.fileName)) return false;

  const declarations = checker.getSymbolAtLocation(name)?.declarations;
  if (declarations?.length) {
    return declarations.every(handle => /(?:^|[/\\])@types[/\\]node[/\\]/u.test(handle.path));
  }
  return format === ModuleKind.CommonJS || /\.c[jt]s$/iu.test(source.fileName);
}

function importSites(source: SourceFile, { project: { checker, program } }: TypeScriptProjectContext) {
  const sites: ImportSite[] = [];
  walkTypeScriptNodes(source.statements, node => {
    if (isImportEqualsDeclaration(node)) {
      const { moduleReference } = node;
      if (isExternalModuleReference(moduleReference) && isStringLiteralLikeNode(moduleReference.expression)) {
        sites.push({
          specifierNode: moduleReference.expression,
          kind: node.isTypeOnly ? "type-only" : "require",
          lookup: "module-specifier",
        });
      }
      return [];
    }
    if (isImportDeclaration(node) || isExportDeclaration(node)) {
      const specifierNode = node.moduleSpecifier;
      if (specifierNode && isStringLiteralLikeNode(specifierNode)) {
        sites.push({ specifierNode, kind: importKind(node), lookup: "module-specifier" });
      }
      return [];
    }
    if (!isCallExpression(node)) return;
    const [specifierNode] = node.arguments;
    if (!specifierNode || !isStringLiteralLikeNode(specifierNode)) return;
    const callee = unwrapExpression(node.expression);
    if (callee.kind === SyntaxKind.ImportKeyword) {
      sites.push({ specifierNode, kind: "dynamic", lookup: "module-specifier" });
    } else if (node.arguments.length === 1 && isIdentifier(callee) && callee.text === "require"
      && isCommonJsRequire(callee, source, checker, program)) {
      sites.push({ specifierNode, kind: "require", lookup: "require-call" });
    }
  });
  return sites;
}

export function collectTypeScriptImports(context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex) {
  const projectDirectory = dirname(context.configPath);
  const { program } = context.project;
  const nodes = new Map<string, FileNode | PackageNode>();
  const relationships: DependencyRelationship[] = [];
  for (const { source, file } of index.sourceFiles()) {
    const importer = fileNode(file);
    for (const { specifierNode, kind, lookup } of importSites(source, context)) {
      const specifier = specifierNode.text;
      const resolved = lookup === "require-call"
        ? program.getResolvedModule(source.fileName, specifier, ModuleKind.CommonJS)
          ?? context.resolveRequire(specifier, dirname(source.fileName))
        : program.getResolvedModuleFromModuleSpecifier(specifierNode);
      let target: FileNode | PackageNode;
      let resolution: ImportEvidence["resolution"] = "typescript";
      if (resolved?.isExternalLibraryImport) {
        const name = resolvedPackageName(specifier, resolved);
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
      relationships.push({
        from: importer.id,
        kind: "IMPORTS",
        to: target.id,
        evidence: {
          file, ...sourceLocation(source, specifierNode),
          import: { specifier, kind, resolution },
        },
      });
    }
  }
  return { nodes: nodes.values(), relationships };
}
