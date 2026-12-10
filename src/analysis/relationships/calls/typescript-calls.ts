import { isAccessorDeclaration, isCallExpression, isClassDeclaration, isEnumMember, isPropertyDeclaration, isVariableDeclaration } from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../../graph/source-identity.ts";
import { sourceLocation } from "../../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../../syntax/typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { resolveTypeScriptCall, type Invocation } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "../../symbols/typescript-declaration-index.ts";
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

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex, includeCallTypes = false) {
  const relationships: DependencyRelationship[] = [];
  const nodes: FileNode[] = [];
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
      const classAccessor = isAccessorDeclaration(statement) && statement.parent && isClassDeclaration(statement.parent);
      const owners = (isPropertyDeclaration(statement) || isEnumMember(statement) || classAccessor) && statement.parent
        ? [...callers, ...(declarations.get(statement.parent) ?? [])]
        : callers;
      const sharedDeclaration = owners.length > 1 && isVariableDeclaration(statement) ? statement : undefined;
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
  }
  return { nodes, relationships };
}

export function resolveTypeScriptCalls(configFile: string) {
  return withTypeScriptProject(configFile, context => {
    const { program, checker } = context.project;
    const index = indexTypeScriptDeclarations(context);
    const calls = collectTypeScriptCalls(checker, index);
    const { ownership } = collectElectronIpc(program, checker, index);
    return {
      ...context.reportMetadata,
      calls: ownership.apply(calls.relationships).map(
        ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
      ),
    };
  });
}
