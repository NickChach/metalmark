import { SyntaxKind, type ExportDeclaration, type Identifier, type ImportDeclaration, type SourceFile, type StringLiteralLikeNode } from "typescript/ast";
import {
  isCallExpression, isExportDeclaration, isExternalModuleReference, isIdentifier, isImportDeclaration,
  isImportEqualsDeclaration, isNamedExports, isNamedImports, isStringLiteralLikeNode,
} from "typescript/ast/is";
import { ModuleKind, type Checker, type Program } from "typescript/sync";
import type { ImportEvidence } from "../../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";

interface ImportSite {
  specifierNode: StringLiteralLikeNode;
  kind: ImportEvidence["kind"];
  lookup: "module-specifier" | "require-call" | "wrapped-dynamic-import";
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

export function collectImportSites(source: SourceFile, { project: { checker, program } }: TypeScriptProjectContext) {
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
    const [argument] = node.arguments;
    if (!argument) return;
    const specifierNode = unwrapExpression(argument);
    if (!isStringLiteralLikeNode(specifierNode)) return;
    const callee = unwrapExpression(node.expression);
    if (callee.kind === SyntaxKind.ImportKeyword) {
      sites.push({
        specifierNode, kind: "dynamic",
        lookup: specifierNode === argument ? "module-specifier" : "wrapped-dynamic-import",
      });
    } else if (node.arguments.length === 1 && isIdentifier(callee) && callee.text === "require"
      && isCommonJsRequire(callee, source, checker, program)) {
      sites.push({ specifierNode, kind: "require", lookup: "require-call" });
    }
  });
  return sites;
}
