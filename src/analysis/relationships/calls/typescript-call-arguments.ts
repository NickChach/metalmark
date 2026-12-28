import { NodeFlags, SyntaxKind, type ArrowFunction, type CallExpression, type Expression, type FunctionExpression,
  type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isArrowFunction, isBinaryExpression, isCallExpression, isFunctionDeclaration, isFunctionExpression, isIdentifier,
  isConditionalExpression, isReturnStatement, isParameterDeclaration, isSpreadElement, isTypeQueryNode, isVariableDeclaration,
} from "typescript/ast/is";
import { SymbolFlags, TypeFlags, type Checker } from "typescript/sync";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { directInvocation, outerExpression, unwrapExpression } from "../../syntax/typescript-ast.ts";
import { bindingIdentifiers } from "../../syntax/typescript-binding-patterns.ts";
import { resolveAlias } from "../../syntax/typescript-bindings.ts";
import { singleLocalAssignment, unchangedBinding } from "./typescript-call-references.ts";

/** Only private, non-escaping functions whose references are all direct calls have a closed set of arguments. */
export function callArguments(checker: Checker, index?: TypeScriptDeclarationIndex) {
  const calls = new Map<Node, ReturnType<typeof callers>>();
  const positions = new Map<ParameterDeclaration, number>();
  const exported = new Map<Node, Set<number>>();

  function callers(fn: Node) {
    const sites: CallExpression[] = [];
    let viaAlias = false;
    const limitations = new Set<string>();
    const source = fn.getSourceFile();
    let declaration;
    if (isFunctionDeclaration(fn)) declaration = fn;
    else if (isFunctionExpression(fn) || isArrowFunction(fn)) {
      const immediate = directInvocation(fn);
      if (immediate && isCallExpression(immediate) && (isArrowFunction(fn) || !fn.name)) return { sites: [immediate], limitations, viaAlias };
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
    function checkExport(binding: typeof symbol, statement: Node) {
      if (statement.parent !== source || !binding) return;
      let ids = exported.get(source);
      if (!ids) {
        const module = checker.getSymbolAtLocation(source);
        if (!module) {
          limitations.add("unknown-caller");
          return;
        }
        ids = new Set(checker.getExportsOfModule(module).map(s => resolveAlias(checker, s)!.id));
        exported.set(source, ids);
      }
      if (ids.has(binding.id)) limitations.add("exported-function");
    }
    checkExport(symbol, isVariableDeclaration(declaration) ? declaration.parent.parent : declaration);
    const references = [...checker.getReferencesToSymbolInFile(source.fileName, symbol)];
    const names = new Set<Node>([declaration.name]);
    if (isFunctionExpression(fn) && fn.name) {
      const local = checker.getSymbolAtLocation(fn.name);
      if (!local) return;
      names.add(fn.name);
      references.push(...checker.getReferencesToSymbolInFile(source.fileName, local));
    }
    for (const handle of references) {
      const reference = handle.resolve();
      if (!reference?.parent) {
        limitations.add("unknown-caller");
        continue;
      }
      if (names.has(reference) || isTypeQueryNode(reference.parent)) continue;
      const value = outerExpression(reference);
      const parent = value.parent;
      if (parent && isCallExpression(parent) && parent.expression === value) {
        sites.push(parent);
      } else if (parent && isVariableDeclaration(parent) && parent.initializer === value
        && isIdentifier(parent.name) && (parent.parent.flags & NodeFlags.Const) && !names.has(parent.name)) {
        const alias = checker.getSymbolAtLocation(parent.name);
        if (!alias || alias.declarations.length !== 1 || names.size >= 64) {
          limitations.add("unknown-caller");
          continue;
        }
        viaAlias = true;
        checkExport(alias, parent.parent.parent);
        names.add(parent.name);
        references.push(...checker.getReferencesToSymbolInFile(source.fileName, alias));
      } else limitations.add("escaping-reference");
    }
    return { sites, limitations, viaAlias };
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

  function selectsDefault(value: Expression | undefined) {
    if (!value || value.kind === SyntaxKind.VoidExpression) return true;
    if (!isIdentifier(value) || value.text !== "undefined") return false;
    const intrinsic = checker.resolveName("undefined", SymbolFlags.Value);
    return !!intrinsic && checker.getSymbolAtLocation(value)?.id === intrinsic.id;
  }

  function sources(parameter: ParameterDeclaration, site?: CallExpression) {
    const fn = parameter.parent;
    if (!site && !calls.has(fn)) calls.set(fn, callers(fn));
    // A particular factory invocation can substitute its own arguments even for an exported factory.
    const scope = site ? { sites: [site], limitations: [], viaAlias: false } : calls.get(fn);
    const limitations = new Set<string>(scope?.limitations);
    const inputs: Expression[] = [];
    if (!scope?.sites.length) limitations.add("unknown-caller");
    if (!positions.has(parameter)) positions.set(parameter, positionOf(parameter));
    const position = positions.get(parameter)!;
    if (position < 0) limitations.add(parameter.dotDotDotToken || !isIdentifier(parameter.name)
      ? "unsupported-flow" : "mutable-binding");
    else for (const call of scope?.sites ?? []) {
      if (call.arguments.slice(0, position + 1).some(isSpreadElement)) {
        limitations.add("unknown-supplier");
        continue;
      }
      let value = call.arguments[position];
      if (parameter.initializer) {
        const actual = value && unwrapExpression(value);
        // Flow narrowing can miss writes inside a closure.
        if (selectsDefault(actual)) value = parameter.initializer;
        else {
          const type = checker.getTypeAtLocation(actual);
          if (type.flags & TypeFlags.Undefined || checker.isTypeAssignableTo(checker.getUndefinedType(), type)) {
            inputs.push(parameter.initializer);
            limitations.add("unknown-supplier");
          }
        }
      }
      if (value) inputs.push(value);
      else limitations.add("unknown-supplier");
    }
    return { inputs, limitations, viaAlias: scope?.viaAlias };
  }

  function supplied(parameter: ParameterDeclaration, site?: CallExpression) {
    const { inputs, limitations } = sources(parameter, site);
    if (!limitations.size) return inputs;
  }
  return Object.assign(supplied, { sources });
}

/** Reserve scoped names for stable local assignments and supplied callbacks.
 * The resolver rechecks the value against the completed declaration index. */
export function callbackNames(checker: Checker) {
  const supplied = callArguments(checker);
  const used = new Map<ParameterDeclaration, string | undefined>();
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
      const { inputs } = supplied.sources(parent);
      if (inputs.some(input => unwrapExpression(input) === fn)) return "<default>." + parent.name.text;
    }
    if (isConditionalExpression(parent) && parent.condition !== expression) {
      let root = outerExpression(parent).parent;
      while (root && isConditionalExpression(root)) root = outerExpression(root).parent;
      if (root && (isVariableDeclaration(root) || isReturnStatement(root) || isArrowFunction(root)
        || isCallExpression(root))) return "<alternative>";
    }
    if (!isCallExpression(parent)) return;
    const position = parent.arguments.findIndex(arg => arg === expression);
    if (position < 0) return;
    const signature = checker.getResolvedSignature(parent);
    const declaration = signature.declaration;
    if (!declaration || checker.isUnknownSignature(signature)) return;
    const name = isFunctionExpression(fn) && fn.name ? fn.name.text : "<callback>";
    if (directInvocation(parent)) return name;
    const owner = declaration.resolve();
    if (!owner || !(isFunctionDeclaration(owner) || isArrowFunction(owner) || isFunctionExpression(owner)) || !owner.body) return;
    const parameter = signature.getParameters()[position]?.valueDeclaration?.resolve();
    if (!parameter || !isParameterDeclaration(parameter) || !isIdentifier(parameter.name)) return;
    if (!used.has(parameter)) {
      const { inputs, limitations, viaAlias } = supplied.sources(parameter);
      // Only direct, unique suppliers previously reserved a callback name.
      const unique = !viaAlias && !limitations.size && inputs.length === 1;
      used.set(parameter, limitations.has("mutable-binding") ? undefined : unique ? "" : "<supplier>");
    }
    const prefix = used.get(parameter);
    if (prefix !== undefined) return prefix ? (name === "<callback>" ? prefix : prefix + "." + name) : name;
  };
}
