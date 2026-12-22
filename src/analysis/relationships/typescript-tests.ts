import { SpanMapFeature, type Expression, type Node, type SourceFile } from "typescript/ast";
import {
  isCallExpression, isIdentifier, isImportDeclaration, isNamedImports, isNamespaceImport, isStringLiteralLikeNode,
  isTaggedTemplateExpression,
} from "typescript/ast/is";
import type { Checker, Program } from "typescript/sync";
import { fileRelationships } from "./file-relationships.ts";
import { compilerLocation, hasOriginalSyntax } from "../source-mapping/source-locations.ts";
import { staticMemberAccess, unwrapExpression } from "../syntax/typescript-ast.ts";
import { isTypeOnlyImport } from "../syntax/typescript-imports.ts";
import { walkCallsInExecutionScope } from "./calls/typescript-call-scope.ts";
import { resolveTypeScriptCall } from "./calls/typescript-call-targets.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
import { inlineCallback, testRunners, type RegistrationKind, type TestRunner } from "./test-runners.ts";

function* runnerImports(source: SourceFile, program: Program) {
  for (const statement of source.statements) {
    if (!isImportDeclaration(statement) || !isStringLiteralLikeNode(statement.moduleSpecifier)) continue;
    const runner = testRunners.get(statement.moduleSpecifier.text);
    if (!runner || isTypeOnlyImport(statement)) continue;
    // Node's built-in test runner is described by ambient module declarations.
    if (!runner.ambient && !program.getResolvedModuleFromModuleSpecifier(statement.moduleSpecifier)?.isExternalLibraryImport) continue;

    yield { runner, clause: statement.importClause };
  }
}

export function isTestSource(file: string, source: SourceFile, program: Program): boolean {
  return /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec|e2e|integration)\.[cm]?[jt]sx?$/u.test(file)
    || !runnerImports(source, program).next().done;
}

interface TestRunnerImport {
  declaration: Node;
  kind: RegistrationKind | "namespace";
  runner: TestRunner;
}

function registrationImports(source: SourceFile, program: Program): ReadonlyMap<string, TestRunnerImport> {
  const imports = new Map<string, TestRunnerImport>();
  for (const { runner, clause } of runnerImports(source, program)) {
    if (!clause) continue;
    const defaultKind = runner.registrations.get("default");
    if (defaultKind && clause.name) {
      imports.set(clause.name.text, { declaration: clause, kind: defaultKind, runner });
    }
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (isNamespaceImport(bindings)) {
      imports.set(bindings.name.text, { declaration: bindings, kind: "namespace", runner });
    } else if (isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        const kind = runner.registrations.get((binding.propertyName ?? binding.name).text);
        if (kind && !binding.isTypeOnly) imports.set(binding.name.text, { declaration: binding, kind, runner });
      }
    }
  }
  return imports;
}

function resolveRegistration(expression: Expression, imports: ReadonlyMap<string, TestRunnerImport>, checker: Checker) {
  let callee = unwrapExpression(expression);
  // A parameterised registration supplies the callback in the outer call, after the data table.
  let factory: string | undefined;
  if (isCallExpression(callee) || isTaggedTemplateExpression(callee)) {
    const member = staticMemberAccess(unwrapExpression(isCallExpression(callee) ? callee.expression : callee.tag));
    if (!member) return;
    factory = member.key;
    callee = unwrapExpression(member.receiver);
  }

  // Read the chain from the import outwards so only that runner's modifiers are accepted.
  const members: string[] = [];
  for (let member = staticMemberAccess(callee); member; member = staticMemberAccess(callee)) {
    members.push(member.key);
    callee = unwrapExpression(member.receiver);
  }
  if (!isIdentifier(callee)) return;
  const imported = imports.get(callee.text);
  if (!imported) return;
  const { runner, declaration } = imported;
  if (factory !== undefined && !runner.factories?.includes(factory)) return;
  let kind = imported.kind === "namespace" ? runner.registrations.get(members.pop() ?? "") : imported.kind;
  if (!kind) return;
  if (kind === "test" && runner.suiteMember && members.at(-1) === runner.suiteMember) {
    kind = "suite";
    members.pop();
  }
  if (members.some(name => name !== "skip" && !runner.modifiers.includes(name))) return;
  if (checker.getSymbolAtLocation(callee)?.declarations.some(handle => handle.resolve() === declaration)) {
    return { kind, runner, skip: members.includes("skip") };
  }
}

export function collectTypeScriptTests(program: Program, checker: Checker, index: TypeScriptDeclarationIndex) {
  const { nodes, relationships, forFile } = fileRelationships();

  for (const { source, file, mapping } of index.sourceFiles()) {
    const imports = registrationImports(source, program);
    if (!imports.size) continue;

    const { ownerFile, emit } = forFile(file);
    const scopes: (readonly Node[])[] = [source.statements];
    for (let roots = scopes.pop(); roots; roots = scopes.pop()) {
      walkCallsInExecutionScope(roots, registration => {
        if (!isCallExpression(registration)) return;
        const resolved = resolveRegistration(registration.expression, imports, checker);
        if (!resolved || resolved.skip || resolved.runner.skipped?.(registration)) return;
        const callback = inlineCallback(registration, resolved.runner);
        if (!callback) return;
        // A genuine invocation can be copied into an entirely synthetic test.
        if (mapping && (!hasOriginalSyntax(mapping, registration, callback.body.pos)
          || !hasOriginalSyntax(mapping, registration, callback.body.pos, SpanMapFeature.CallHierarchy))) return;
        if (resolved.kind === "suite") {
          scopes.push([callback.body]);
          return;
        }

        const subtests = resolved.runner.subtests?.(callback.parameters[0], checker);
        walkCallsInExecutionScope([...callback.parameters, callback.body], call => {
          if (subtests && isCallExpression(call)) subtests.visit(call, resolveRegistration(call.expression, imports, checker));
          const target = resolveTypeScriptCall(call, checker, index);
          if (!target) return;
          emit({
            from: ownerFile.id,
            kind: "TESTS",
            to: target.id,
            evidence: { file, ...compilerLocation(source, call) },
          });
        }, {
          skipDeclarations: subtests?.skipped,
          includeInlineCallbacks: true,
          includeLocalFunctions: resolved.runner.includeLocalFunctions,
        });
      });
    }
  }
  return { nodes, relationships };
}
