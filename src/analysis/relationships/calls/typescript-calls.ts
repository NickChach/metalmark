import type { GlobalConstructorEvidence } from "../../../graph/dependency-graph.ts";
import { callCandidates, type CallImplementation } from "./typescript-call-candidates.ts";
import { SyntaxKind, type Node } from "typescript/ast";
import {
  isAccessorDeclaration, isCallExpression, isConditionalExpression, isClassDeclaration, isEnumMember, isObjectLiteralExpression,
  isPropertyDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import { callClassifier, globalConstructors, type CallDestination, type UnresolvedCall } from "./call-destination.ts";
import { enclosingDeclaration } from "../../graph/unresolved.ts";
import { fileRelationships, type CompilerTarget } from "../file-relationships.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { projectRelationships, withIpcOwnership } from "../../source-mapping/relationship-projection.ts";
import { outerExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../../syntax/typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { callBinding, isInvocation, resolveTypeScriptCall, type Invocation } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "../../symbols/typescript-declaration-index.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { genericCallDependencies } from "../types/typescript-generic-call-dependencies.ts";

interface ResolvedCall {
  globalConstructor?: GlobalConstructorEvidence;
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

export function collectTypeScriptCalls(
  context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex,
  { includeCallTypes = false, includeUnresolved = false, loaders }: {
    includeCallTypes?: boolean; includeUnresolved?: boolean; loaders?: ReadonlySet<Node>;
  } = {},
) {
  const { checker } = context.project;
  const global = globalConstructors(context, index);
  const classify = includeUnresolved ? callClassifier(context, index, global) : undefined;
  const { nodes, relationships, forFile } = fileRelationships();
  const unresolvedCalls: UnresolvedCall[] = [];
  const callImplementations: CallImplementation[] = [];
  const pending: (() => void)[] = [];
  const candidates = includeUnresolved ? callCandidates(checker, index) : undefined;
  const resolveCallTypes = includeCallTypes ? genericCallDependencies(checker, index) : undefined;

  for (const { source, file, declarations, topLevel } of index.sourceFiles()) {
    const { ownerFile, emit } = forFile(file);
    const destinations = new Map<Invocation, CallDestination>();
    const resolvedSites = new Map<Invocation, CompilerTarget[]>();
    function resolveSite(call: Invocation) {
      let site = resolvedSites.get(call);
      if (!site) {
        site = [];
        const binding = callBinding(call, checker, index);
        const target = resolveTypeScriptCall(call, checker, index, binding);
        if (candidates && isCallExpression(call) && !loaders?.has(call)) {
          if (target) candidates.observe(target, call);
          if (!target || target.kind === "variable") pending.push(() => {
            const result = candidates.resolve(call, target);
            if (!result) return;
            const end = source.getLineAndCharacterOfPosition(call.end);
            callImplementations.push({
              file, ...compilerLocation(source, call), endLine: end.line + 1, endColumn: end.character + 1,
              ...(loaders && { from: enclosingDeclaration(call, declarations) ?? ownerFile.id }), ...result,
            });
          });
        }
        if (classify && !target) destinations.set(call, classify(binding, call));
        if (classify && target && index.generatedIds.has(target.id)) destinations.set(call, { destination: "unknown" });
        if (target) {
          const globalConstructor = binding.constructorAlias ? global(binding, call) : undefined;
          site.push({ kind: "CALLS", to: target.id, evidence: {
            file, ...compilerLocation(source, call), ...(globalConstructor && { globalConstructor }),
          } });
          if (resolveCallTypes && isCallExpression(call)) {
            for (const dependency of resolveCallTypes(call)) {
              site.push({
                kind: "TYPE_DEPENDS_ON", origin: "syntax", to: dependency.target.id,
                evidence: { file, ...compilerLocation(source, dependency.site) },
              });
            }
          }
        }
        resolvedSites.set(call, site);
      }
      return site;
    }

    const options = {
      includeInlineCallbacks: true, includeDeferredCallbacks: true, includeLocalFunctions: true,
    };
    for (const [statement, callers] of declarations) {
      // Conditional bodies already belong to the enclosing execution scope.
      const containerExpression = outerExpression(statement).parent;
      if (containerExpression && isConditionalExpression(containerExpression)) continue;
      const roots = callRoots(statement, declarations);
      if (!roots.length) continue;
      const parent = statement.parent;
      let container;
      if (parent && isObjectLiteralExpression(parent)) container = outerExpression(parent).parent;
      else if (isPropertyDeclaration(statement) || isEnumMember(statement)
        || (isAccessorDeclaration(statement) && parent && isClassDeclaration(parent))) container = parent;
      const containerOwners = container && declarations.get(container);
      const owners = containerOwners ? [...callers, ...containerOwners] : callers;
      const sharedDeclaration = callers.length > 1 && isVariableDeclaration(statement) ? statement : undefined;
      walkCallsInExecutionScope(roots, call => {
        const sites = resolveSite(call);
        if (!sites.length) return;
        const callOwners = sharedDeclaration ? bindingSiteOwners(call, sharedDeclaration, owners) : owners;
        for (const caller of callOwners) {
          for (const site of sites) emit({ from: caller.id, ...site });
        }
      }, options);
    }
    walkCallsInExecutionScope(source.statements, call => {
      for (const site of resolveSite(call)) emit({ from: ownerFile.id, ...site });
    }, { ...options, skipDeclarations: topLevel });
    if (classify) {
      walkTypeScriptNodes(source.statements, node => {
        if (!isInvocation(node) || loaders?.has(node) || (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword)) return;
        const site = resolvedSites.get(node);
        // A compiler-only target will be dropped during projection. Keep the invocation
        // as a candidate until all copies of its original site have been reconciled.
        if (!site?.some(edge => edge.kind === "CALLS" && !index.generatedIds.has(edge.to))) {
          const end = source.getLineAndCharacterOfPosition(node.end);
          unresolvedCalls.push({
            ...destinations.get(node) ?? classify(callBinding(node, checker, index), node),
            endLine: end.line + 1, endColumn: end.character + 1,
            file, ...compilerLocation(source, node), reason: site ? "no-local-target" : "unsupported-scope",
            ...(loaders && { from: enclosingDeclaration(node, declarations) }),
          });
        }
      });
    }
  }
  for (const collect of pending) collect();
  callImplementations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column
    || a.endLine - b.endLine || a.endColumn - b.endColumn);
  return { nodes, relationships, ...(includeUnresolved && { unresolvedCalls, callImplementations }) };
}

export function resolveTypeScriptCalls(configFile: ProjectInput, { includeUnresolved = false } = {}) {
  return withTypeScriptProject(configFile, context => {
    const index = indexTypeScriptDeclarations(context);
    const calls = collectTypeScriptCalls(context, index, { includeUnresolved });
    const inputs = withIpcOwnership(context, { calls: calls.relationships });
    const projection = projectRelationships(context, inputs);
    const relationships = projection?.relationships.filter(edge => edge.kind === "CALLS") ?? inputs.relationships;
    const unresolvedCalls = projection && calls.unresolvedCalls
      ? projection.unresolvedCalls(calls.unresolvedCalls) : calls.unresolvedCalls;
    const callImplementations = calls.callImplementations && projection
      ? projection.implementations(calls.callImplementations) : calls.callImplementations;
    const metadata = context.reportMetadata;
    return {
      ...metadata,
      ...(projection?.diagnostics?.length && { diagnostics: [...(metadata.diagnostics ?? []), ...projection.diagnostics] }),
      ...(unresolvedCalls && { unresolvedCalls, callImplementations }),
      calls: relationships.map(
        ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
      ),
    };
  });
}
