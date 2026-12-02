import type { CallOrNewExpression, Node, VariableDeclaration } from "typescript/ast";
import { isBindingElement, isEnumMember, isPropertyDeclaration, isVariableDeclaration } from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { sourceLocation } from "./typescript-ast.ts";
import { bindingElementOwners } from "./typescript-binding-patterns.ts";
import { callRoots, walkCallsInExecutionScope } from "./typescript-call-scope.ts";
import { resolveTypeScriptCall } from "./typescript-call-targets.ts";
import {
  indexTypeScriptDeclarations, type TopLevelSymbol, type TypeScriptDeclarationIndex,
} from "./typescript-declaration-index.ts";
import { withTypeScriptProject } from "./typescript-project.ts";

interface ResolvedCall {
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

function destructuringCallOwners(
  call: CallOrNewExpression,
  declaration: VariableDeclaration,
  owners: readonly TopLevelSymbol[],
): readonly TopLevelSymbol[] {
  for (let child: Node = call; child !== declaration && child.parent; child = child.parent) {
    const element = child.parent;
    if (isBindingElement(element) && element.initializer === child) {
      const defaultOwners = bindingElementOwners(element, declaration.name, owners);
      if (defaultOwners) return defaultOwners;
    }
  }
  return owners;
}

export function collectTypeScriptCalls(checker: Checker, index: TypeScriptDeclarationIndex): DependencyRelationship[] {
  const calls: DependencyRelationship[] = [];

  for (const { source, file, declarations } of index.sourceFiles()) {
    for (const [statement, callers] of declarations) {
      const roots = callRoots(statement, declarations);
      if (!roots.length) continue;
      const owners = (isPropertyDeclaration(statement) || isEnumMember(statement)) && statement.parent
        ? [...callers, ...(declarations.get(statement.parent) ?? [])]
        : callers;
      const sharedDeclaration = owners.length > 1 && isVariableDeclaration(statement) ? statement : undefined;
      walkCallsInExecutionScope(roots, call => {
        const target = resolveTypeScriptCall(call, checker, index);
        if (!target) return;
        const evidence = { file, ...sourceLocation(source, call) };
        const callOwners = sharedDeclaration ? destructuringCallOwners(call, sharedDeclaration, owners) : owners;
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
