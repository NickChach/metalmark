import { isAccessorDeclaration, isClassDeclaration, isEnumMember, isPropertyDeclaration, isVariableDeclaration } from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { sourceLocation } from "../../syntax/typescript-ast.ts";
import { bindingSiteOwners } from "../../syntax/typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { resolveTypeScriptCall, type Invocation } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "../../symbols/typescript-declaration-index.ts";
import { withTypeScriptProject } from "../../../project/typescript-project.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
    const resolvedSites = new Map<Invocation, Pick<DependencyRelationship, "to" | "evidence"> | null>();
    for (const [statement, callers] of declarations) {
      const roots = callRoots(statement, declarations);
      if (!roots.length) continue;
      const classAccessor = isAccessorDeclaration(statement) && statement.parent && isClassDeclaration(statement.parent);
      const owners = (isPropertyDeclaration(statement) || isEnumMember(statement) || classAccessor) && statement.parent
        ? [...callers, ...(declarations.get(statement.parent) ?? [])]
        : callers;
      const sharedDeclaration = owners.length > 1 && isVariableDeclaration(statement) ? statement : undefined;
      walkCallsInExecutionScope(roots, call => {
        let site = resolvedSites.get(call);
        if (site === undefined) {
          const target = resolveTypeScriptCall(call, checker, index);
          site = target ? { to: target.id, evidence: { file, ...sourceLocation(source, call) } } : null;
          resolvedSites.set(call, site);
        }
        if (!site) return;
        const callOwners = sharedDeclaration ? bindingSiteOwners(call, sharedDeclaration, owners) : owners;
        for (const caller of callOwners) {
          calls.push({ from: caller.id, kind: "CALLS", ...site });
        }
      }, { includeInlineCallbacks: true, includeReturnedObjectMembers: true });
    }
  }
  return calls;
}

export function resolveTypeScriptCalls(configFile: string) {
  return withTypeScriptProject(configFile, context => ({
    ...context.reportMetadata,
    calls: collectTypeScriptCalls(context.project.checker, indexTypeScriptDeclarations(context)).map(
      ({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence }),
    ),
  }));
}
