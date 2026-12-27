import { isBuiltin } from "node:module";
import { NodeFlags, SyntaxKind, type Expression, type Node } from "typescript/ast";
import {
  isArrayLiteralExpression, isArrowFunction, isBinaryExpression, isBindingElement, isCallExpression, isConditionalExpression,
  isElementAccessExpression, isFunctionDeclaration, isFunctionExpression, isIdentifier, isImportDeclaration, isExportDeclaration,
  isMethodDeclaration, isModuleDeclaration, isNewExpression, isParameterDeclaration, isStringLiteralLikeNode,
  isVariableDeclaration,
} from "typescript/ast/is";
import { isIntersectionType, isUnionType, SymbolFlags, TypeFlags, type NodeHandle, type Symbol } from "typescript/sync";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { CompilerSite } from "../../source-mapping/source-locations.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { sourceLocation, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { isModuleMember, resolveExpressionBinding } from "../../syntax/typescript-bindings.ts";
import { isTypeOnlyImport } from "../../syntax/typescript-imports.ts";
import { resolvedPackageName } from "../imports/typescript-imports.ts";
import type { callBinding } from "./typescript-call-targets.ts";

type Destination = "standard-library" | "node-builtin" | "external-dependency" | "project-local" | "dynamic" | "unknown";

export interface CallDestination {
  destination: Destination;
  evidence?: {
    basis: "value-binding" | "module-export" | "receiver" | "parameter" | "computed-access"
      | "ambiguous-receiver" | "unindexed-declaration" | "runtime-value";
    module?: string;
    package?: string;
    declaration?: { file: string; line: number; column: number };
  };
}

export interface UnresolvedCall extends CompilerSite, CallDestination {
  from?: string;
  endLine: number;
  endColumn: number;
  reason: "unsupported-scope" | "no-local-target";
}

type Binding = ReturnType<typeof callBinding>;
const unknown = { destination: "unknown" } as const;

function dynamic(basis: "parameter" | "computed-access" | "ambiguous-receiver" | "runtime-value"): CallDestination {
  return { destination: "dynamic", evidence: { basis } };
}

/** A type declaration alone cannot distinguish a native receiver from an injected implementation. */
export function callClassifier({ project: { checker, program } }: TypeScriptProjectContext, index: TypeScriptDeclarationIndex) {
  const sources = new Map(Array.from(index.sourceFiles(), entry => [entry.source.path, entry]));
  function origin(handle: NodeHandle) {
    const metadata = program.getSourceFileMetadata(handle.path);
    if (metadata?.isDefaultLibrary) return "default";
    if (metadata?.isFromExternalLibrary) return "external";
    if (sources.has(handle.path)) return "project";
  }

  function library(binding: Symbol | undefined, kind: "default" | "external") {
    return binding?.declarations.length && binding.declarations.every(handle => origin(handle) === kind);
  }

  function nativeReceiver(expression: Expression) {
    const seen = new Set<number>();
    let value = unwrapExpression(expression);
    while (true) {
      if (isArrayLiteralExpression(value)) return true;
      if (isNewExpression(value)) return !!library(resolveExpressionBinding(value.expression, checker).binding, "default");
      const binding = resolveExpressionBinding(value, checker).binding;
      if (isIdentifier(value) && library(binding, "default")) return true;
      if (binding && seen.has(binding.id)) return false;
      if (binding) seen.add(binding.id);
      const node = binding?.valueDeclaration?.resolve();
      if (isIdentifier(value) && node && isVariableDeclaration(node) && node.initializer
        && (node.parent.flags & NodeFlags.Const)) {
        value = unwrapExpression(node.initializer);
        continue;
      }
      const type = checker.getNonNullableType(checker.getTypeAtLocation(value));
      return !!(type.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike));
    }
  }

  // Follow barrel exports to the supplying module, never through an import used only as a type.
  function importedModule(expression: Expression) {
    const value = unwrapExpression(expression);
    if (!isIdentifier(value)) return;
    let binding = checker.getSymbolAtLocation(value);
    const seen = new Set<number>();
    while (binding && (binding.flags & SymbolFlags.Alias) && !seen.has(binding.id)) {
      seen.add(binding.id);
      let node: Node | undefined = binding.declarations[0]?.resolve();
      while (node && !isImportDeclaration(node) && !isExportDeclaration(node)) {
        if ("isTypeOnly" in node && node.isTypeOnly) return null;
        node = node.parent;
      }
      if (!node) return;
      if (isImportDeclaration(node) ? isTypeOnlyImport(node) : node.isTypeOnly) return null;
      const literal = node.moduleSpecifier;
      if (literal && isStringLiteralLikeNode(literal)) {
        const resolved = program.getResolvedModuleFromModuleSpecifier(literal);
        if (resolved?.isExternalLibraryImport || (!resolved && isBuiltin(literal.text))) return { literal, resolved };
      }
      binding = checker.getImmediateAliasedSymbol(binding);
    }
  }

  function external(target: Symbol, value: Expression, access: Binding["access"]): CallDestination {
    const expression = access?.receiver ?? value;
    const imported = importedModule(expression);
    if (imported === null) return unknown;
    if (access && !isModuleMember(access, target, checker, index)
      && (!imported || !library(resolveExpressionBinding(expression, checker).binding, "external"))) {
      return dynamic("runtime-value");
    }
    if (imported) {
      const { literal, resolved } = imported;
      const specifier = literal.text;
      if (resolved) {
        return { destination: "external-dependency", evidence: {
          basis: "module-export", module: specifier, package: resolvedPackageName(specifier, resolved),
        } };
      }
      return { destination: "node-builtin", evidence: { basis: "module-export", module: specifier } };
    }
    if (!access && (!isIdentifier(expression) || !((checker.getSymbolAtLocation(expression)?.flags ?? 0) & SymbolFlags.Alias))) {
      return unknown;
    }
    // Namespace re-exports and awaited imports may have no direct import at this site.
    let node: Node | undefined = target.valueDeclaration?.resolve();
    while (node) {
      if (isModuleDeclaration(node) && isStringLiteralLikeNode(node.name) && isBuiltin(node.name.text)) {
        return { destination: "node-builtin", evidence: { basis: "module-export", module: node.name.text } };
      }
      node = node.parent;
    }
    return { destination: "external-dependency", evidence: { basis: "module-export" } };
  }

  return function classify({ value, access, target, ambiguous }: Binding): CallDestination {
    if (ambiguous) return dynamic("ambiguous-receiver");
    if (!access && isElementAccessExpression(value)) return dynamic("computed-access");
    if (!access && (isCallExpression(value) || isConditionalExpression(value)
      || (isBinaryExpression(value) && (value.operatorToken.kind === SyntaxKind.QuestionQuestionToken
        || value.operatorToken.kind === SyntaxKind.BarBarToken || value.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken)))) {
      return dynamic("runtime-value");
    }
    const handle = target?.valueDeclaration;
    if (access) {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(access.receiver));
      if (isUnionType(type) || isIntersectionType(type)) return dynamic("ambiguous-receiver");
    }
    if (!target || !handle) {
      if (access) {
        const receiver = resolveExpressionBinding(access.receiver, checker).binding?.valueDeclaration;
        if (receiver && isParameterDeclaration.Handle(receiver)) return dynamic("parameter");
      }
      if (isArrowFunction(value) || isFunctionExpression(value)) return local(value);
      return unknown;
    }
    if (isParameterDeclaration.Handle(handle)) return dynamic("parameter");
    if (library(target, "default")) {
      if (access && !nativeReceiver(access.receiver)) return dynamic("runtime-value");
      return { destination: "standard-library", evidence: { basis: access ? "receiver" : "value-binding" } };
    }
    if (library(target, "external")) return external(target, value, access);
    if (origin(handle) !== "project") return unknown;
    const declaration = handle.resolve();
    if (!declaration) return unknown;
    if (isVariableDeclaration(declaration) && !(declaration.parent.flags & NodeFlags.Const)) return dynamic("runtime-value");
    if (isBindingElement(declaration)) return dynamic("runtime-value");
    if (access && !isMethodDeclaration(declaration) && !isModuleMember(access, target, checker, index)) return dynamic("runtime-value");
    if (isFunctionDeclaration(declaration) || isMethodDeclaration(declaration)
      || index.resolveDeclaration(handle) || index.resolveVariable(handle)) return local(declaration, handle);
    return unknown;
  };

  function local(node: Node, handle?: NodeHandle): CallDestination {
    const entry = sources.get(node.getSourceFile().path);
    if (!entry || entry.mapping) return unknown;
    const symbol = handle && (index.resolveDeclaration(handle)?.symbol ?? index.resolveVariable(handle));
    const { line, column } = symbol ?? sourceLocation(entry.source, node);
    return { destination: "project-local", evidence: {
      basis: symbol ? "value-binding" : "unindexed-declaration", declaration: { file: entry.file, line, column },
    } };
  }
}
