import { isAccessorDeclaration, isClassDeclaration, isEnumMember, isPropertyDeclaration, isVariableDeclaration } from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { sourceLocation } from "./typescript-ast.ts";
import { bindingSiteOwners } from "./typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { resolveTypeScriptCall } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TypeScriptDeclarationIndex,
} from "./typescript-declaration-index.ts";
import { withTypeScriptProject } from "./typescript-project.ts";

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
    for (const [statement, callers] of declarations) {
      const roots = callRoots(statement, declarations);
      if (!roots.length) continue;
      const classAccessor = isAccessorDeclaration(statement) && statement.parent && isClassDeclaration(statement.parent);
      const owners = (isPropertyDeclaration(statement) || isEnumMember(statement) || classAccessor) && statement.parent
        ? [...callers, ...(declarations.get(statement.parent) ?? [])]
        : callers;
      const sharedDeclaration = owners.length > 1 && isVariableDeclaration(statement) ? statement : undefined;
      walkCallsInExecutionScope(roots, call => {
        const target = resolveTypeScriptCall(call, checker, index);
        if (!target) return;
        const evidence = { file, ...sourceLocation(source, call) };
        const callOwners = sharedDeclaration ? bindingSiteOwners(call, sharedDeclaration, owners) : owners;
        for (const caller of callOwners) {
          calls.push({ from: caller.id, kind: "CALLS", to: target.id, evidence });
        }
      }, { includeInlineCallbacks: true });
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
