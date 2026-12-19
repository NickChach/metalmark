import { SyntaxKind } from "typescript/ast";
import {
  isAccessorDeclaration, isCallExpression, isClassDeclaration, isEnumMember, isObjectLiteralExpression,
  isPropertyDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../../graph/source-identity.ts";
import { outerExpression, sourceLocation, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../../syntax/typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { isInvocation, resolveTypeScriptCall, type Invocation } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "../../symbols/typescript-declaration-index.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import { withTypeScriptProject } from "../../../project/typescript-project.ts";
import { genericCallDependencies } from "../types/typescript-generic-call-dependencies.ts";
import { collectElectronIpc } from "../electron-ipc.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

interface UnresolvedCall extends Pick<ResolvedCall, "file" | "line" | "column"> {
  reason: "unsupported-scope" | "no-local-target";
}

export function collectTypeScriptCalls(
  checker: Checker, index: TypeScriptDeclarationIndex, { includeCallTypes = false, includeUnresolved = false } = {},
) {
  const relationships: DependencyRelationship[] = [];
  const nodes: FileNode[] = [];
  const unresolvedCalls: UnresolvedCall[] = [];
  const resolveCallTypes = includeCallTypes ? genericCallDependencies(checker, index) : undefined;

  for (const { source, file, declarations } of index.sourceFiles()) {
    const ownerFile = fileNode(file);
    type Site = Omit<DependencyRelationship, "from">;
    const resolvedSites = new Map<Invocation, Site[]>();
    function resolveSite(call: Invocation) {
      let site = resolvedSites.get(call);
      if (!site) {
        site = [];
        const target = resolveTypeScriptCall(call, checker, index);
        if (target) {
          site.push({ kind: "CALLS", to: target.id, evidence: { file, ...sourceLocation(source, call) } });
          if (resolveCallTypes && isCallExpression(call)) {
            for (const dependency of resolveCallTypes(call)) {
              site.push({
                kind: "TYPE_DEPENDS_ON", to: dependency.target.id,
                evidence: { file, ...sourceLocation(source, dependency.site) },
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
          for (const site of sites) relationships.push({ from: caller.id, ...site });
        }
      }, options);
    }
    const beforeFileCalls = relationships.length;
    walkCallsInExecutionScope(source.statements, call => {
      for (const site of resolveSite(call)) relationships.push({ from: ownerFile.id, ...site });
    }, { ...options, skipDeclarations: declarations });
    if (relationships.length !== beforeFileCalls) nodes.push(ownerFile);
    if (includeUnresolved) {
      walkTypeScriptNodes(source.statements, node => {
        if (!isInvocation(node) || (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword)) return;
        const site = resolvedSites.get(node);
        if (!site?.length) {
          unresolvedCalls.push({ file, ...sourceLocation(source, node), reason: site ? "no-local-target" : "unsupported-scope" });
        }
      });
    }
  }
  return { nodes, relationships, ...(includeUnresolved && { unresolvedCalls }) };
}

export function resolveTypeScriptCalls(configFile: ProjectInput, { includeUnresolved = false } = {}) {
  return withTypeScriptProject(configFile, context => {
    const { program, checker } = context.project;
    const index = indexTypeScriptDeclarations(context);
    const calls = collectTypeScriptCalls(checker, index, { includeUnresolved });
    const { ownership } = collectElectronIpc(program, checker, index);
    return {
      ...context.reportMetadata,
      ...(calls.unresolvedCalls && { unresolvedCalls: calls.unresolvedCalls }),
      calls: ownership.apply(calls.relationships).map(
        ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
      ),
    };
  });
}
