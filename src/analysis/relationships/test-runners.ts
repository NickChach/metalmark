import { SyntaxKind, type CallExpression, type Expression, type Node } from "typescript/ast";
import {
  isArrowFunction, isFunctionExpression, isIdentifier, isObjectLiteralExpression, isPropertyAssignment,
  isSpreadAssignment, isStringLiteralLikeNode,
} from "typescript/ast/is";
import type { Checker } from "typescript/sync";
import { staticMemberAccess, staticPropertyName, unwrapExpression } from "../syntax/typescript-ast.ts";

export type RegistrationKind = "test" | "suite";

export interface TestRunner {
  registrations: ReadonlyMap<string, RegistrationKind>;
  modifiers: readonly string[];
  factories?: readonly string[];
  suiteMembers?: readonly string[];
  ambient?: boolean;
  callbackStart: number;
  skipped?(call: CallExpression): boolean;
  subtests?(context: Node | undefined, checker: Checker): {
    visit(call: CallExpression, imported?: { runner: TestRunner; skip: boolean }): void;
    skipped: ReadonlyMap<Node, CallExpression>;
  };
  includeLocalFunctions?: boolean;
}

const vitest: TestRunner = {
  registrations: new Map([["test", "test"], ["it", "test"], ["describe", "suite"]]),
  modifiers: ["only", "concurrent", "sequential", "fails"],
  factories: ["each", "for"],
  callbackStart: 1,
  skipped: call => skippedByOptions(call.arguments[1], false),
};

const nodeTest: TestRunner = {
  registrations: new Map([["default", "test"], ["test", "test"], ["it", "test"], ["describe", "suite"], ["suite", "suite"]]),
  modifiers: ["only"],
  suiteMembers: ["describe", "suite"],
  ambient: true,
  callbackStart: 0,
  // Also accepts (options, callback) without a title, including string skip reasons.
  skipped: call => skippedByOptions(call.arguments.at(-2), true),
  subtests: nodeSubtests,
};

const playwright: TestRunner = {
  registrations: new Map([["test", "test"]]),
  modifiers: ["only"],
  suiteMembers: ["describe"],
  callbackStart: 1,
  includeLocalFunctions: true,
};

export const testRunners: ReadonlyMap<string, TestRunner> = new Map([
  ["vitest", vitest], ["node:test", nodeTest], ["@playwright/test", playwright],
]);

function skippedByOptions(argument: Expression | undefined, allowReason: boolean): boolean {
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
      || (allowReason && isStringLiteralLikeNode(value) && value.text.length > 0);
  }
  return false;
}

export function inlineCallback(call: CallExpression, runner: TestRunner) {
  // Node also accepts a callback with no test name.
  for (const argument of call.arguments.slice(runner.callbackStart, 3)) {
    const callback = unwrapExpression(argument);
    if (isArrowFunction(callback) || isFunctionExpression(callback)) return callback;
  }
}

// The walker visits each registration before its callback. Track actual parameter
// declarations so a shadowed name or an unrelated .test() never inherits skip rules.
function nodeSubtests(context: Node | undefined, checker: Checker) {
  const contexts = new Set(context ? [context] : []);
  const skipped = new Map<Node, CallExpression>();
  function isContextTest(call: CallExpression) {
    const member = staticMemberAccess(unwrapExpression(call.expression));
    if (member?.key !== "test") return false;
    const receiver = unwrapExpression(member.receiver);
    if (!isIdentifier(receiver)) return false;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration?.resolve();
    return declaration && contexts.has(declaration);
  }
  function visit(call: CallExpression, imported?: { runner: TestRunner; skip: boolean }) {
    if (imported?.runner !== nodeTest && !isContextTest(call)) return;
    const callback = inlineCallback(call, nodeTest);
    if (!callback) return;
    if (imported?.skip || nodeTest.skipped?.(call)) skipped.set(callback, call);
    else if (callback.parameters[0]) contexts.add(callback.parameters[0]);
  }
  return { visit, skipped };
}
