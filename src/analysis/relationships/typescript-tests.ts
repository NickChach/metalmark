import { SyntaxKind, type CallExpression, type Expression, type Node, type SourceFile } from "typescript/ast";
import {
  isArrowFunction, isCallExpression, isFunctionExpression, isIdentifier, isImportDeclaration, isNamedImports, isNamespaceImport,
  isStringLiteralLikeNode,
} from "typescript/ast/is";
import type { Checker, Program } from "typescript/sync";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";
import { sourceLocation, staticMemberAccess, unwrapExpression } from "../syntax/typescript-ast.ts";
import { walkCallsInExecutionScope } from "./calls/typescript-call-scope.ts";
import { resolveTypeScriptCall } from "./calls/typescript-call-targets.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";

type RegistrationKind = "test" | "suite";

interface VitestImport {
  declaration: Node;
  kind: RegistrationKind | "namespace";
}

function registrationKind(name: string): RegistrationKind | undefined {
  if (name === "test" || name === "it") return "test";
  if (name === "describe") return "suite";
}

function vitestImports(source: SourceFile, program: Program): ReadonlyMap<string, VitestImport> {
  const imports = new Map<string, VitestImport>();
  for (const statement of source.statements) {
    if (!isImportDeclaration(statement) || !isStringLiteralLikeNode(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== "vitest") continue;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (!bindings || clause.phaseModifier === SyntaxKind.TypeKeyword) continue;
    if (!program.getResolvedModuleFromModuleSpecifier(statement.moduleSpecifier)?.isExternalLibraryImport) continue;

    if (isNamespaceImport(bindings)) {
      imports.set(bindings.name.text, { declaration: bindings, kind: "namespace" });
    } else if (isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        const kind = registrationKind((binding.propertyName ?? binding.name).text);
        if (kind && !binding.isTypeOnly) imports.set(binding.name.text, { declaration: binding, kind });
      }
    }
  }
  return imports;
}

function resolveRegistration(expression: Expression, imports: ReadonlyMap<string, VitestImport>, checker: Checker) {
  let callee = unwrapExpression(expression);
  const modifier = staticMemberAccess(callee);
  if (modifier?.key === "only") callee = unwrapExpression(modifier.receiver);

  const member = staticMemberAccess(callee);
  const name = member ? unwrapExpression(member.receiver) : callee;
  if (!isIdentifier(name)) return;
  const imported = imports.get(name.text);
  if (!imported) return;
  const kind = member
    ? imported.kind === "namespace" && registrationKind(member.key)
    : imported.kind !== "namespace" && imported.kind;
  if (kind && checker.getSymbolAtLocation(name)?.declarations.some(handle => handle.resolve() === imported.declaration)) {
    return kind;
  }
}

function inlineCallback(call: CallExpression) {
  // Vitest accepts an optional options object before the callback.
  for (const argument of call.arguments.slice(1, 3)) {
    const callback = unwrapExpression(argument);
    if (isArrowFunction(callback) || isFunctionExpression(callback)) return callback;
  }
}

export function collectTypeScriptTests(program: Program, checker: Checker, index: TypeScriptDeclarationIndex) {
  const nodes: FileNode[] = [];
  const relationships: DependencyRelationship[] = [];

  for (const { source, file } of index.sourceFiles()) {
    const imports = vitestImports(source, program);
    if (!imports.size) continue;

    const testFile = fileNode(file);
    const startingCount = relationships.length;
    const scopes: (readonly Node[])[] = [source.statements];
    for (let roots = scopes.pop(); roots; roots = scopes.pop()) {
      walkCallsInExecutionScope(roots, registration => {
        if (!isCallExpression(registration)) return;
        const kind = resolveRegistration(registration.expression, imports, checker);
        if (!kind) return;
        const callback = inlineCallback(registration);
        if (!callback) return;
        if (kind === "suite") {
          scopes.push([callback.body]);
          return;
        }

        walkCallsInExecutionScope([...callback.parameters, callback.body], call => {
          const target = resolveTypeScriptCall(call, checker, index);
          if (!target) return;
          relationships.push({
            from: testFile.id,
            kind: "TESTS",
            to: target.id,
            evidence: { file, ...sourceLocation(source, call) },
          });
        });
      });
    }
    if (relationships.length > startingCount) nodes.push(testFile);
  }
  return { nodes, relationships };
}
