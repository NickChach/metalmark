import { isBuiltin } from "node:module";
import { NodeFlags, SyntaxKind, type Expression, type Node, type StringLiteralLikeNode } from "typescript/ast";
import {
  isArrowFunction, isAwaitExpression, isBinaryExpression, isBindingElement, isCallExpression, isClassLikeDeclaration, isConditionalExpression,
  isElementAccessExpression, isExternalModuleReference, isFunctionDeclaration, isFunctionExpression, isIdentifier,
  isImportDeclaration, isImportEqualsDeclaration, isExportDeclaration,
  isNewExpression, isMethodDeclaration, isParameterDeclaration, isStringLiteralLikeNode,
  isVariableDeclaration,
} from "typescript/ast/is";
import { isIntersectionType, isUnionType, ModuleKind, SymbolFlags, type NodeHandle, type ResolvedModule, type Symbol } from "typescript/sync";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { CompilerSite } from "../../source-mapping/source-locations.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { sourceLocation, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { awaitedImport, isModuleMember, resolveAlias } from "../../syntax/typescript-bindings.ts";
import { isTypeOnlyImport, resolveLiteralModule } from "../../syntax/typescript-imports.ts";
import { resolvedPackageName } from "../imports/typescript-imports.ts";
import { builtinDeclaration, callSignatures, type CallSignatureEvidence } from "./typescript-call-signature.ts";
import type { GlobalConstructorEvidence } from "../../../graph/dependency-graph.ts";
import { globalBindings } from "./typescript-global-bindings.ts";
import { callReceivers } from "./typescript-call-receivers.ts";
import { callValues } from "./typescript-call-values.ts";
import type { callBinding, Invocation } from "./typescript-call-targets.ts";

type Destination = "standard-library" | "node-builtin" | "external-dependency" | "project-local" | "dynamic" | "unknown";

export interface CallDestination {
  destination: Destination;
  evidence?: {
    basis: "global-binding" | "value-binding" | "module-export" | "receiver" | "factory-result" | "parameter" | "computed-access"
      | "ambiguous-receiver" | "ambiguous-binding" | "unindexed-declaration" | "runtime-value";
    global?: string;
    wellKnownSymbol?: string;
    module?: string;
    package?: string;
    declaration?: { file: string; line: number; column: number };
    signature?: CallSignatureEvidence;
    signatureCandidates?: CallSignatureEvidence[];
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

function dynamic(basis: "parameter" | "computed-access" | "ambiguous-receiver" | "ambiguous-binding" | "runtime-value"): CallDestination {
  return { destination: "dynamic", evidence: { basis } };
}

export function globalConstructors(context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex) {
  const resolve = globalBindings(context, index);
  return (binding: Binding, call: Invocation): GlobalConstructorEvidence | undefined => {
    const result = resolve(binding, call);
    if (!result) return;
    const { name: global, provider } = result;
    if (provider === "competing" || provider === "written") {
      return { global, destination: "dynamic", basis: provider === "written" ? "runtime-value" : "ambiguous-binding" };
    }
    return { global, basis: "global-binding",
      destination: provider === "default" ? "standard-library" : provider === "node" ? "node-builtin" : "unknown" };
  };
}

/** A type declaration alone cannot distinguish a native receiver from an injected implementation. */
export function callClassifier(context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex,
  global = globalConstructors(context, index)) {
  const { checker, program } = context.project;
  const { receiver: receiverEvidence, produced } = callReceivers(context, index, classify);
  const values = callValues(checker, index);
  const sources = new Map(Array.from(index.sourceFiles(), entry => [entry.source.path, entry]));
  const signature = callSignatures(context, sources, values);
  function origin(handle: NodeHandle | undefined) {
    if (!handle) return;
    const metadata = program.getSourceFileMetadata(handle.path);
    if (metadata?.isDefaultLibrary) return "default";
    if (metadata?.isFromExternalLibrary) return "external";
    if (sources.has(handle.path)) return "project";
  }

  function library(binding: Symbol | undefined, kind: "default" | "external") {
    return binding?.declarations.length && binding.declarations.every(handle => origin(handle) === kind);
  }

  const modules = new Map<StringLiteralLikeNode, ResolvedModule | undefined>();
  function supplier(literal: StringLiteralLikeNode, dynamicImport = false) {
    if (!modules.has(literal)) {
      modules.set(literal, dynamicImport ? resolveLiteralModule(context, literal, ModuleKind.ESNext)
        : program.getResolvedModuleFromModuleSpecifier(literal));
    }
    const resolved = modules.get(literal);
    if (resolved?.isExternalLibraryImport || (!resolved && isBuiltin(literal.text))) return { literal, resolved };
  }

  // Follow barrel exports to the supplying module, never through an import used only as a type.
  function importedModule(expression: Expression) {
    const value = unwrapExpression(expression);
    const awaited = awaitedImport(value);
    if (awaited) return supplier(awaited.literal, true);
    if (!isIdentifier(value)) return;
    let binding = values.raw(value);
    const seen = new Set<number>();
    while (binding && (binding.flags & SymbolFlags.Alias) && !seen.has(binding.id)) {
      seen.add(binding.id);
      let node: Node | undefined = binding.declarations[0]?.resolve();
      while (node && !isImportDeclaration(node) && !isExportDeclaration(node)) {
        if ("isTypeOnly" in node && node.isTypeOnly) return null;
        if (isImportEqualsDeclaration(node) && isExternalModuleReference(node.moduleReference)) {
          const literal = node.moduleReference.expression;
          if (isStringLiteralLikeNode(literal)) return supplier(literal);
        }
        node = node.parent;
      }
      if (!node) return;
      if (isImportDeclaration(node) ? isTypeOnlyImport(node) : node.isTypeOnly) return null;
      const literal = node.moduleSpecifier;
      if (literal && isStringLiteralLikeNode(literal)) {
        const imported = supplier(literal);
        if (imported) return imported;
      }
      binding = checker.getImmediateAliasedSymbol(binding);
    }
  }

  function external(target: Symbol, value: Expression, access: Binding["access"]): CallDestination {
    const expression = access ? values.origin(access.receiver) : value;
    const imported = importedModule(expression);
    if (imported === null) return unknown;
    const module = builtinDeclaration(target.valueDeclaration?.resolve());
    if (!imported && module && isIdentifier(expression)) {
      // Some Node declarations also expose their export as a global. Require
      // identity with that export, including through aliases of the global.
      const symbol = values.raw(expression);
      const parent = values.raw(module);
      if (symbol && parent && library(symbol, "external")) {
        const exported = checker.getMemberInModuleExports(parent, symbol.name);
        if (resolveAlias(checker, exported)?.id === symbol.id) {
          return { destination: "node-builtin", evidence: { basis: "value-binding", module: module.text } };
        }
      }
    }
    if (access && !isModuleMember(access, target, checker, index)
      && (!imported || !library(values.valueSymbol(expression), "external"))) {
      return receiverEvidence(access, target.valueDeclaration!) ?? dynamic("runtime-value");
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
    if (!access && (!isIdentifier(expression) || !((values.raw(expression)?.flags ?? 0) & SymbolFlags.Alias))) {
      return unknown;
    }
    // Namespace re-exports may have no direct import at this site.
    if (module) return { destination: "node-builtin", evidence: { basis: "module-export", module: module.text } };
    return { destination: "external-dependency", evidence: { basis: "module-export" } };
  }

  function classify({ value, access, target, ambiguous }: Binding, call: Invocation): CallDestination {
    if (isNewExpression(call) && !ambiguous) {
      const provider = global({ value, access, target }, call);
      if (provider) {
        const { destination, ...evidence } = provider;
        return { destination, evidence };
      }
    }
    if (ambiguous) return dynamic("ambiguous-receiver");
    if (!access && isElementAccessExpression(value)) return dynamic("computed-access");
    if (!access && isCallExpression(value)) {
      const signature = checker.getResolvedSignature(call);
      const selected = signature.declaration;
      if (selected && !checker.isUnknownSignature(signature) && origin(selected) === "external") {
        return produced(value, selected, "factory-result") ?? dynamic("runtime-value");
      }
      return dynamic("runtime-value");
    }
    if (!access && (isAwaitExpression(value) || isConditionalExpression(value)
      || (isBinaryExpression(value) && (value.operatorToken.kind === SyntaxKind.QuestionQuestionToken
        || value.operatorToken.kind === SyntaxKind.BarBarToken || value.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken)))) {
      return dynamic("runtime-value");
    }
    const handle = target?.valueDeclaration;
    if (access) {
      const type = values.receiverType(access.receiver);
      if (isUnionType(type) || isIntersectionType(type)) {
        if (target && (library(target, "default") || library(target, "external"))) {
          const verified = receiverEvidence(access, handle ?? target.declarations[0]);
          if (verified) return verified;
        }
        return dynamic("ambiguous-receiver");
      }
    }
    if (!target || !handle) {
      if (access) {
        const receiver = values.valueSymbol(access.receiver)?.valueDeclaration;
        if (receiver && isParameterDeclaration.Handle(receiver)) return dynamic("parameter");
      }
      if (access && (target?.declarations.length || isElementAccessExpression(value))) return dynamic("runtime-value");
      if (isArrowFunction(value) || isFunctionExpression(value) || isClassLikeDeclaration(value)) return local(value);
      return unknown;
    }
    if (isParameterDeclaration.Handle(handle)) return dynamic("parameter");
    if (library(target, "external")) return external(target, value, access);
    const standard = library(target, "default");
    const mixed = !standard && target.declarations.length > 1
      && target.declarations.every(d => origin(d) === "default" || origin(d) === "external");
    // Platform declarations can merge with an ambient package's overloads.
    // Selecting an overload does not establish which runtime provides the function.
    if (mixed && target.declarations.every(isFunctionDeclaration.Handle)) return dynamic("ambiguous-binding");
    if (standard || (mixed && origin(handle) === "default"
      && origin(checker.getResolvedSignature(call).declaration) === "default")) {
      if (access) return receiverEvidence(access, handle) ?? dynamic("runtime-value");
      return { destination: "standard-library", evidence: { basis: "value-binding" } };
    }
    if (origin(handle) !== "project") return unknown;
    const declaration = handle.resolve();
    if (!declaration) return unknown;
    if (isVariableDeclaration(declaration) && !(declaration.parent.flags & NodeFlags.Const)) return dynamic("runtime-value");
    if (isBindingElement(declaration)) return dynamic("runtime-value");
    if (access && !isMethodDeclaration(declaration) && !isModuleMember(access, target, checker, index)) return dynamic("runtime-value");
    if (isFunctionDeclaration(declaration) || isMethodDeclaration(declaration) || isClassLikeDeclaration(declaration)
      || index.resolveDeclaration(handle) || index.resolveVariable(handle)) return local(declaration, handle);
    return unknown;
  }

  function local(node: Node, handle?: NodeHandle): CallDestination {
    const entry = sources.get(node.getSourceFile().path);
    if (!entry || entry.mapping) return unknown;
    const symbol = handle && (index.resolveDeclaration(handle)?.symbol ?? index.resolveVariable(handle));
    const { line, column } = symbol ?? sourceLocation(entry.source, node);
    return { destination: "project-local", evidence: {
      basis: symbol ? "value-binding" : "unindexed-declaration", declaration: { file: entry.file, line, column },
    } };
  }

  return (binding: Binding, call: Invocation) => {
    const result = { ...classify(binding, call) };
    if (binding.wellKnownSymbol && result.evidence) {
      result.evidence = { ...result.evidence, wellKnownSymbol: binding.wellKnownSymbol };
    }
    if (result.destination === "dynamic" && result.evidence) {
      const competing = result.evidence.basis === "ambiguous-binding" ? binding.target?.declarations : undefined;
      Object.assign(result.evidence, signature(call, binding, competing));
    }
    return result;
  };
}
