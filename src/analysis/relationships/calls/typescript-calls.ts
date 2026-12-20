import { SyntaxKind } from "typescript/ast";
import {
  isAccessorDeclaration, isCallExpression, isClassDeclaration, isEnumMember, isObjectLiteralExpression,
  isPropertyDeclaration, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../../graph/source-identity.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { mappedDeclarations } from "../../source-mapping/mapped-declarations.ts";
import { mappedDependencies, mappedUnresolvedCalls } from "../../source-mapping/mapped-relationships.ts";
import { outerExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../../syntax/typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { isInvocation, resolveTypeScriptCall, type Invocation } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "../../symbols/typescript-declaration-index.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import { sourceMappings } from "../../../project/content-mappers/source-mappings.ts";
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
          site.push({ kind: "CALLS", to: target.id, evidence: { file, ...compilerLocation(source, call) } });
          if (resolveCallTypes && isCallExpression(call)) {
            for (const dependency of resolveCallTypes(call)) {
              site.push({
                kind: "TYPE_DEPENDS_ON", to: dependency.target.id,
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
        // A compiler-only target will be dropped during projection. Keep the invocation
        // as a candidate until all copies of its original site have been reconciled.
        if (!site?.some(edge => edge.kind === "CALLS" && !index.generatedIds.has(edge.to))) {
          unresolvedCalls.push({ file, ...compilerLocation(source, node), reason: site ? "no-local-target" : "unsupported-scope" });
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
    const ipc = collectElectronIpc(program, checker, index);
    const sources = sourceMappings(context);
    let relationships = ipc.ownership.apply(calls.relationships);
    let { unresolvedCalls } = calls;
    if (sources.mapped.size) {
      const declarations = mappedDeclarations(index, sources);
      const result = mappedDependencies({ relationships, moduleNodes: ipc.nodes, relocateHandler: ipc.relocateHandler },
        sources, declarations);
      relationships = result.relationships;
      if (unresolvedCalls) unresolvedCalls = mappedUnresolvedCalls(unresolvedCalls, sources, result.resolvedCalls);
    }
    return {
      ...context.reportMetadata,
      ...(unresolvedCalls && { unresolvedCalls }),
      calls: relationships.map(
        ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
      ),
    };
  });
}
