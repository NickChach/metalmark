import { SyntaxKind, type ExportDeclaration, type Node, type ImportDeclaration, type SourceFile, type StringLiteralLikeNode } from "typescript/ast";
import {
  isCallExpression, isExportDeclaration, isExternalModuleReference, isImportDeclaration,
  isImportEqualsDeclaration, isImportTypeNode, isLiteralTypeNode, isNamedExports, isStringLiteralLikeNode,
} from "typescript/ast/is";
import { ModuleKind, type Checker, type Program } from "typescript/sync";
import type { ImportEvidence } from "../../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { requireBinding } from "../../syntax/require-binding.ts";
import { unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { isTypeOnlyImport } from "../../syntax/typescript-imports.ts";

interface ImportSite {
  syntax: Node;
  specifierNode?: StringLiteralLikeNode;
  kind: ImportEvidence["kind"];
  lookup: "module-specifier" | "inline-type" | "require-call" | "wrapped-dynamic-import";
}

function importKind(statement: ImportDeclaration | ExportDeclaration): ImportEvidence["kind"] {
  if (isImportDeclaration(statement)) {
    if (!statement.importClause) return "side-effect";
    return isTypeOnlyImport(statement) ? "type-only" : "runtime";
  }
  if (statement.isTypeOnly) return "type-only";
  const bindings = statement.exportClause;
  return bindings && isNamedExports(bindings) && bindings.elements.length && bindings.elements.every(element => element.isTypeOnly)
    ? "type-only" : "runtime";
}

function isCommonJsRequire(name: Node, source: SourceFile, checker: Checker, program: Program): boolean {
  const binding = requireBinding(checker, name);
  if (!binding) return false;
  const format = program.getSourceFileMetadata(source.fileName)?.impliedNodeFormat;
  if (format === ModuleKind.ESNext || /\.m[jt]s$/iu.test(source.fileName)) return false;
  return binding === "node" || (binding === "unresolved" && (format === ModuleKind.CommonJS || /\.c[jt]s$/iu.test(source.fileName)));
}

export function collectImportSites(
  source: SourceFile, { project: { checker, program } }: TypeScriptProjectContext, loaders?: Set<Node>,
) {
  const sites: ImportSite[] = [];
  walkTypeScriptNodes(source.statements, node => {
    // Inline types already have semantic type edges. Only collect missing
    // module evidence here, preserving the ordinary graph's edge set.
    if (loaders && isImportTypeNode(node) && isLiteralTypeNode(node.argument)
      && isStringLiteralLikeNode(node.argument.literal)) {
      sites.push({ syntax: node, specifierNode: node.argument.literal, kind: "type-only", lookup: "inline-type" });
      // Keep walking nested import types in generic arguments.
    }
    if (isImportEqualsDeclaration(node)) {
      const { moduleReference } = node;
      if (isExternalModuleReference(moduleReference) && isStringLiteralLikeNode(moduleReference.expression)) {
        sites.push({
          syntax: node, specifierNode: moduleReference.expression,
          kind: node.isTypeOnly ? "type-only" : "require",
          lookup: "module-specifier",
        });
      }
      return [];
    }
    if (isImportDeclaration(node) || isExportDeclaration(node)) {
      const specifierNode = node.moduleSpecifier;
      if (specifierNode && isStringLiteralLikeNode(specifierNode)) {
        sites.push({ syntax: node, specifierNode, kind: importKind(node), lookup: "module-specifier" });
      }
      return [];
    }
    if (!isCallExpression(node)) return;
    const [argument] = node.arguments;
    if (!argument) return;
    const value = unwrapExpression(argument);
    const specifierNode = isStringLiteralLikeNode(value) ? value : undefined;
    if (!specifierNode && !loaders) return;
    const callee = unwrapExpression(node.expression);
    if (callee.kind === SyntaxKind.ImportKeyword) {
      sites.push({
        syntax: node, specifierNode, kind: "dynamic",
        lookup: specifierNode === argument ? "module-specifier" : "wrapped-dynamic-import",
      });
    } else if (node.arguments.length === 1 && isCommonJsRequire(callee, source, checker, program)) {
      loaders?.add(node);
      sites.push({ syntax: node, specifierNode, kind: "require", lookup: "require-call" });
    }
  });
  return sites;
}
