import { NodeFlags, type ArrowFunction, type CallExpression, type Expression, type FunctionExpression,
  type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isArrowFunction, isBinaryExpression, isCallExpression, isFunctionDeclaration, isFunctionExpression, isIdentifier,
  isParameterDeclaration, isSpreadElement, isTypeQueryNode, isVariableDeclaration,
} from "typescript/ast/is";
import { TypeFlags, type Checker } from "typescript/sync";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { directInvocation, outerExpression, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { bindingIdentifiers } from "../../syntax/typescript-binding-patterns.ts";
import { resolveAlias } from "../../syntax/typescript-bindings.ts";
import { singleLocalAssignment, unchangedBinding } from "./typescript-call-references.ts";

/** Only private, non-escaping functions whose references are all direct calls have a closed set of arguments. */
export function callArguments(checker: Checker, index?: TypeScriptDeclarationIndex) {
  const calls = new Map<Node, CallExpression[] | undefined>();
  const positions = new Map<ParameterDeclaration, number>();
  const exported = new Map<Node, Set<number>>();

  function callers(fn: Node) {
    const source = fn.getSourceFile();
    let declaration;
    if (isFunctionDeclaration(fn)) declaration = fn;
    else if (isFunctionExpression(fn) || isArrowFunction(fn)) {
      const immediate = directInvocation(fn);
      if (immediate && isCallExpression(immediate) && (isArrowFunction(fn) || !fn.name)) return [immediate];
      const parent = outerExpression(fn).parent;
      if (parent && isVariableDeclaration(parent) && (parent.parent.flags & NodeFlags.Const)) declaration = parent;
    }
    if (!declaration?.name || !isIdentifier(declaration.name)) return;
    if (index) {
      const owner = index.resolveNode(declaration);
      if (!owner || index.generatedIds.has(owner.id)) return;
    }
    const symbol = checker.getSymbolAtLocation(declaration.name);
    if (symbol?.declarations.length !== 1) return;
    const statement = isVariableDeclaration(declaration) ? declaration.parent.parent : declaration;
    if (statement.parent === source) {
      let ids = exported.get(source);
      if (!ids) {
        const module = checker.getSymbolAtLocation(source);
        if (!module) return;
        ids = new Set(checker.getExportsOfModule(module).map(s => resolveAlias(checker, s)!.id));
        exported.set(source, ids);
      }
      if (ids.has(symbol.id)) return;
    }
    const references = [...checker.getReferencesToSymbolInFile(source.fileName, symbol)];
    // A named function expression has a second binding visible only in its body.
    const localName = isFunctionExpression(fn) && fn.name;
    if (localName) {
      const local = checker.getSymbolAtLocation(localName);
      if (!local) return;
      references.push(...checker.getReferencesToSymbolInFile(source.fileName, local));
    }
    const result: CallExpression[] = [];
    for (const handle of references) {
      const reference = handle.resolve();
      if (!reference?.parent) return;
      if (reference === declaration.name || reference === localName || isTypeQueryNode(reference.parent)) continue;
      const value = outerExpression(reference);
      const call = value.parent;
      if (!call || !isCallExpression(call) || call.expression !== value) return;
      result.push(call);
    }
    return result;
  }

  function positionOf(parameter: ParameterDeclaration) {
    if (parameter.dotDotDotToken) return -1;
    const fn = parameter.parent;
    if (!isFunctionDeclaration(fn) && !isFunctionExpression(fn) && !isArrowFunction(fn)) return -1;
    for (const name of bindingIdentifiers(parameter.name)) {
      if (!unchangedBinding(name, checker, parameter.name === name)) return -1;
    }
    const first = fn.parameters[0].name;
    return fn.parameters.indexOf(parameter) - (isIdentifier(first) && first.text === "this" ? 1 : 0);
  }

  return function supplied(parameter: ParameterDeclaration, site?: CallExpression) {
    const fn = parameter.parent;
    if (!site && !calls.has(fn)) calls.set(fn, callers(fn));
    // A caller consuming a factory result can use its own actual argument. A call
    // inside the function must be valid for every possible caller.
    const sites = site ? [site] : calls.get(fn);
    if (!sites?.length) return;
    if (!positions.has(parameter)) positions.set(parameter, positionOf(parameter));
    const position = positions.get(parameter)!;
    if (position < 0) return;
    const inputs: Expression[] = [];
    for (const call of sites) {
      if (call.arguments.slice(0, position + 1).some(isSpreadElement)) return;
      let value = call.arguments[position];
      if (parameter.initializer) {
        const type = value && checker.getTypeAtLocation(unwrapExpression(value));
        if (!type || type.flags & TypeFlags.Undefined) value = parameter.initializer;
        else if (checker.isTypeAssignableTo(checker.getUndefinedType(), type)) return;
      }
      if (!value) return;
      inputs.push(value);
    }
    return inputs;
  };
}

/** Reserve scoped names for stable local assignments and supplied callbacks.
 * The resolver rechecks the value against the completed declaration index. */
export function callbackNames(checker: Checker) {
  const supplied = callArguments(checker);
  return (fn: ArrowFunction | FunctionExpression) => {
    const expression = outerExpression(fn);
    const parent = expression.parent;
    if (!parent) return;
    if (isVariableDeclaration(parent) && isIdentifier(parent.name)
      && singleLocalAssignment(parent, checker) === expression) return parent.name.text;
    if (isBinaryExpression(parent) && parent.right === expression && isIdentifier(parent.left)) {
      const local = checker.getSymbolAtLocation(parent.left)?.valueDeclaration?.resolve();
      if (local && isVariableDeclaration(local) && singleLocalAssignment(local, checker) === expression) return parent.left.text;
    }
    if (isParameterDeclaration(parent) && parent.initializer === expression && isIdentifier(parent.name)) {
      const inputs = supplied(parent);
      if (inputs?.length && inputs.every(input => unwrapExpression(input) === fn)) return "<default>." + parent.name.text;
    }
    if (!isCallExpression(parent)) return;
    const position = parent.arguments.findIndex(arg => arg === expression);
    if (position < 0) return;
    const signature = checker.getResolvedSignature(parent);
    const declaration = signature.declaration;
    if (!declaration || checker.isUnknownSignature(signature)) return;
    const name = isFunctionExpression(fn) && fn.name ? fn.name.text : "<callback>";
    if (directInvocation(parent)) return name;
    if (declaration.path !== fn.getSourceFile().path) return;
    const parameter = signature.getParameters()[position]?.valueDeclaration?.resolve();
    if (!parameter || !isParameterDeclaration(parameter)) return;
    const inputs = supplied(parameter);
    if (inputs?.length === 1 && unwrapExpression(inputs[0]) === fn) return name;
  };
}
