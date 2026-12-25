import { SyntaxKind, type Node } from "typescript/ast";
import {
  isAccessorDeclaration, isCallExpression, isClassDeclaration, isEnumMember, isObjectLiteralExpression,
  isPropertyDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import { enclosingDeclaration } from "../../graph/unresolved.ts";
import { fileRelationships, type CompilerTarget } from "../file-relationships.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { projectRelationships, withIpcOwnership } from "../../source-mapping/relationship-projection.ts";
import { outerExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../../syntax/typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { isInvocation, resolveTypeScriptCall, type Invocation } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "../../symbols/typescript-declaration-index.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import { withTypeScriptProject } from "../../../project/typescript-project.ts";
import { genericCallDependencies } from "../types/typescript-generic-call-dependencies.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

interface UnresolvedCall extends Pick<ResolvedCall, "file" | "line" | "column"> {
  from?: string;
  endLine: number;
  endColumn: number;
  reason: "unsupported-scope" | "no-local-target";
}

export function collectTypeScriptCalls(
  checker: Checker, index: TypeScriptDeclarationIndex,
  { includeCallTypes = false, includeUnresolved = false, loaders }: {
    includeCallTypes?: boolean; includeUnresolved?: boolean; loaders?: ReadonlySet<Node>;
  } = {},
) {
  const { nodes, relationships, forFile } = fileRelationships();
  const unresolvedCalls: UnresolvedCall[] = [];
  const resolveCallTypes = includeCallTypes ? genericCallDependencies(checker, index) : undefined;

  for (const { source, file, declarations } of index.sourceFiles()) {
    const { ownerFile, emit } = forFile(file);
    const resolvedSites = new Map<Invocation, CompilerTarget[]>();
    function resolveSite(call: Invocation) {
      let site = resolvedSites.get(call);
      if (!site) {
        site = [];
        const target = resolveTypeScriptCall(call, checker, index);
        if (target) {
          site.push({ kind: "CALLS", to: target.id, evidence: { file, ...compilerLocation(source, call) } });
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

    const options = { includeInlineCallbacks: true, includeReturnedObjectMembers: true, includeLocalFunctions: true };
    for (const [statement, callers] of declarations) {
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
    }, { ...options, skipDeclarations: declarations });
    if (includeUnresolved) {
      walkTypeScriptNodes(source.statements, node => {
        if (!isInvocation(node) || loaders?.has(node) || (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword)) return;
        const site = resolvedSites.get(node);
        // A compiler-only target will be dropped during projection. Keep the invocation
        // as a candidate until all copies of its original site have been reconciled.
        if (!site?.some(edge => edge.kind === "CALLS" && !index.generatedIds.has(edge.to))) {
          const end = source.getLineAndCharacterOfPosition(node.end);
          unresolvedCalls.push({
            endLine: end.line + 1, endColumn: end.character + 1,
            file, ...compilerLocation(source, node), reason: site ? "no-local-target" : "unsupported-scope",
            ...(loaders && { from: enclosingDeclaration(node, declarations) }),
          });
        }
      });
    }
  }
  return { nodes, relationships, ...(includeUnresolved && { unresolvedCalls }) };
}

export function resolveTypeScriptCalls(configFile: ProjectInput, { includeUnresolved = false } = {}) {
  return withTypeScriptProject(configFile, context => {
    const { checker } = context.project;
    const index = indexTypeScriptDeclarations(context);
    const calls = collectTypeScriptCalls(checker, index, { includeUnresolved });
    const inputs = withIpcOwnership(context, { calls: calls.relationships });
    const projection = projectRelationships(context, inputs);
    const relationships = projection?.relationships.filter(edge => edge.kind === "CALLS") ?? inputs.relationships;
    const unresolvedCalls = projection && calls.unresolvedCalls
      ? projection.unresolvedCalls(calls.unresolvedCalls) : calls.unresolvedCalls;
    const metadata = context.reportMetadata;
    return {
      ...metadata,
      ...(projection?.diagnostics?.length && { diagnostics: [...(metadata.diagnostics ?? []), ...projection.diagnostics] }),
      // Keep the existing calls command's location-only JSON contract.
      ...(unresolvedCalls && { unresolvedCalls: unresolvedCalls.map(({ file, line, column, reason }) =>
        ({ file, line, column, reason })) }),
      calls: relationships.map(
        ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
      ),
    };
  });
}
