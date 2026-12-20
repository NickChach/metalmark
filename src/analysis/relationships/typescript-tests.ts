import { SyntaxKind, type CallExpression, type Expression, type Node, type SourceFile } from "typescript/ast";
import {
  isArrowFunction, isCallExpression, isFunctionExpression, isIdentifier, isImportDeclaration, isNamedImports, isNamespaceImport,
  isObjectLiteralExpression, isPropertyAssignment, isSpreadAssignment, isStringLiteralLikeNode, isTaggedTemplateExpression,
} from "typescript/ast/is";
import type { Checker, Program } from "typescript/sync";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";
import { compilerLocation } from "../source-mapping/source-locations.ts";
import { staticMemberAccess, staticPropertyName, unwrapExpression } from "../syntax/typescript-ast.ts";
import { isTypeOnlyImport } from "../syntax/typescript-imports.ts";
import { walkCallsInExecutionScope } from "./calls/typescript-call-scope.ts";
import { resolveTypeScriptCall } from "./calls/typescript-call-targets.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";

type RegistrationKind = "test" | "suite";
type TestRunner = "vitest" | "node:test" | "@playwright/test";

function isTestRunner(specifier: string): specifier is TestRunner {
  return specifier === "vitest" || specifier === "node:test" || specifier === "@playwright/test";
}

function* runnerImports(source: SourceFile, program: Program) {
  for (const statement of source.statements) {
    if (!isImportDeclaration(statement) || !isStringLiteralLikeNode(statement.moduleSpecifier)) continue;
    const runner = statement.moduleSpecifier.text;
    if (!isTestRunner(runner) || isTypeOnlyImport(statement)) continue;
    // Node's built-in test runner is described by ambient module declarations.
    if (runner !== "node:test" && !program.getResolvedModuleFromModuleSpecifier(statement.moduleSpecifier)?.isExternalLibraryImport) continue;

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

function registrationKind(name: string, runner: TestRunner): RegistrationKind | undefined {
  if (name === "test" || (name === "it" && runner !== "@playwright/test")
    || (name === "default" && runner === "node:test")) return "test";
  if (name === "describe" && runner !== "@playwright/test") return "suite";
}

function registrationImports(source: SourceFile, program: Program): ReadonlyMap<string, TestRunnerImport> {
  const imports = new Map<string, TestRunnerImport>();
  for (const { runner, clause } of runnerImports(source, program)) {
    if (!clause) continue;
    if (runner === "node:test" && clause.name) {
      imports.set(clause.name.text, { declaration: clause, kind: "test", runner });
    }
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (isNamespaceImport(bindings)) {
      imports.set(bindings.name.text, { declaration: bindings, kind: "namespace", runner });
    } else if (isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        const kind = registrationKind((binding.propertyName ?? binding.name).text, runner);
        if (kind && !binding.isTypeOnly) imports.set(binding.name.text, { declaration: binding, kind, runner });
      }
    }
  }
  return imports;
}

function bindRegistration(callee: Expression, imports: ReadonlyMap<string, TestRunnerImport>, checker: Checker) {
  const member = staticMemberAccess(callee);
  const name = member ? unwrapExpression(member.receiver) : callee;
  if (!isIdentifier(name)) return;
  const imported = imports.get(name.text);
  if (!imported) return;
  const kind = member
    ? imported.kind === "namespace" && registrationKind(member.key, imported.runner)
    : imported.kind !== "namespace" && imported.kind;
  if (kind && checker.getSymbolAtLocation(name)?.declarations.some(handle => handle.resolve() === imported.declaration)) {
    return { kind, runner: imported.runner };
  }
}

function resolveRegistration(expression: Expression, imports: ReadonlyMap<string, TestRunnerImport>, checker: Checker) {
  let callee = unwrapExpression(expression);
  // Vitest parameterisation returns a registration function. The outer call supplies
  // the test body, while data tables and their callbacks are outside that body.
  let vitestOnly = false;
  if (isCallExpression(callee) || isTaggedTemplateExpression(callee)) {
    const factory = staticMemberAccess(unwrapExpression(isCallExpression(callee) ? callee.expression : callee.tag));
    if (factory?.key !== "each" && factory?.key !== "for") return;
    vitestOnly = true;
    callee = unwrapExpression(factory.receiver);
  }
  for (let modifier = staticMemberAccess(callee); modifier; modifier = staticMemberAccess(callee)) {
    if (modifier.key === "concurrent" || modifier.key === "sequential" || modifier.key === "fails") vitestOnly = true;
    else if (modifier.key !== "only") break;
    callee = unwrapExpression(modifier.receiver);
  }

  const registration = bindRegistration(callee, imports, checker);
  if (vitestOnly && registration?.runner !== "vitest") return;
  if (registration) return registration;

  const describe = staticMemberAccess(callee);
  if (describe?.key !== "describe") return;
  const owner = bindRegistration(unwrapExpression(describe.receiver), imports, checker);
  if (owner?.kind === "test" && (owner.runner === "@playwright/test" || owner.runner === "node:test")) {
    return { kind: "suite" as const, runner: owner.runner };
  }
}

function skippedByOptions(call: CallExpression, runner: TestRunner): boolean {
  if (runner === "@playwright/test") return false;
  // Node also accepts (options, callback) without a title.
  const argument = runner === "node:test" ? call.arguments.at(-2) : call.arguments[1];
  if (!argument) return false;
  const options = unwrapExpression(argument);
  if (!isObjectLiteralExpression(options)) return false;
  for (let i = options.properties.length - 1; i >= 0; i--) {
    const property = options.properties[i];
    // A later spread or computed key could override an earlier skip flag.
    if (isSpreadAssignment(property)) return false;
    const name = staticPropertyName(property.name);
    if (!name) return false;
    if (name.key !== "skip") continue;
    if (!isPropertyAssignment(property)) return false;
    const value = unwrapExpression(property.initializer);
    return value.kind === SyntaxKind.TrueKeyword
      || (runner === "node:test" && isStringLiteralLikeNode(value) && value.text.length > 0);
  }
  return false;
}

function inlineCallback(call: CallExpression, runner: TestRunner) {
  // Node also accepts a callback with no test name.
  for (const argument of call.arguments.slice(runner === "node:test" ? 0 : 1, 3)) {
    const callback = unwrapExpression(argument);
    if (isArrowFunction(callback) || isFunctionExpression(callback)) return callback;
  }
}

// The walker visits each registration before its callback. Track actual parameter
// declarations so a shadowed name or an unrelated .test() never inherits skip rules.
function nodeSubtests(context: Node, checker: Checker) {
  const contexts = new Set([context]);
  const skipped = new Map<Node, CallExpression>();
  function visit(call: CallExpression) {
    const member = staticMemberAccess(unwrapExpression(call.expression));
    if (member?.key !== "test") return;
    const receiver = unwrapExpression(member.receiver);
    if (!isIdentifier(receiver)) return;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration?.resolve();
    if (!declaration || !contexts.has(declaration)) return;
    const callback = inlineCallback(call, "node:test");
    if (!callback) return;
    if (skippedByOptions(call, "node:test")) skipped.set(callback, call);
    else if (callback.parameters[0]) contexts.add(callback.parameters[0]);
  }
  return { visit, skipped };
}

export function collectTypeScriptTests(program: Program, checker: Checker, index: TypeScriptDeclarationIndex) {
  const nodes: FileNode[] = [];
  const relationships: DependencyRelationship[] = [];

  for (const { source, file } of index.sourceFiles()) {
    const imports = registrationImports(source, program);
    if (!imports.size) continue;

    const testFile = fileNode(file);
    const startingCount = relationships.length;
    const scopes: (readonly Node[])[] = [source.statements];
    for (let roots = scopes.pop(); roots; roots = scopes.pop()) {
      walkCallsInExecutionScope(roots, registration => {
        if (!isCallExpression(registration)) return;
        const resolved = resolveRegistration(registration.expression, imports, checker);
        if (!resolved || skippedByOptions(registration, resolved.runner)) return;
        const callback = inlineCallback(registration, resolved.runner);
        if (!callback) return;
        if (resolved.kind === "suite") {
          scopes.push([callback.body]);
          return;
        }

        const context = resolved.runner === "node:test" ? callback.parameters[0] : undefined;
        const subtests = context && nodeSubtests(context, checker);
        walkCallsInExecutionScope([...callback.parameters, callback.body], call => {
          if (subtests && isCallExpression(call)) subtests.visit(call);
          const target = resolveTypeScriptCall(call, checker, index);
          if (!target) return;
          relationships.push({
            from: testFile.id,
            kind: "TESTS",
            to: target.id,
            evidence: { file, ...compilerLocation(source, call) },
          });
        }, {
          skipDeclarations: subtests?.skipped,
          includeInlineCallbacks: true,
          includeLocalFunctions: resolved.runner === "@playwright/test",
        });
      });
    }
    if (relationships.length > startingCount) nodes.push(testFile);
  }
  return { nodes, relationships };
}
