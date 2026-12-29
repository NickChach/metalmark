import { NodeFlags, SyntaxKind, type CallOrNewExpression, type Expression, type Node, type ParameterDeclaration } from "typescript/ast";
import {
  isAccessExpression, isArrayLiteralExpression, isArrowFunction, isBlock, isCallExpression, isElementAccessExpression, isClassLikeDeclaration,
  isFunctionDeclaration, isFunctionExpression, isFunctionLikeDeclaration, isIdentifier, isNewExpression,
  isObjectLiteralExpression, isParameterDeclaration, isPropertyAssignment, isShorthandPropertyAssignment, isVariableDeclaration,
} from "typescript/ast/is";
import { SymbolFlags, type Symbol, TypeFlags, type Checker, type Type } from "typescript/sync";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { directInvocation, outerExpression, staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { resolveExpressionBinding } from "../../syntax/typescript-bindings.ts";
import { accessKinds } from "../values/typescript-value-access.ts";
import { bindingAccess, branchValues, type callReferences, constantMember } from "./typescript-call-references.ts";

type References = ReturnType<typeof callReferences>;

// A callback can complete in its enclosing statement when the actual helper
// is synchronous and every use of its parameter is an immediate invocation.
function synchronousArgument(fn: Node, checker: Checker, symbols: References) {
  if ((!isArrowFunction(fn) && (!isFunctionExpression(fn) || fn.name)) || fn.asteriskToken
    || fn.modifiers?.some(m => m.kind === SyntaxKind.AsyncKeyword)) return false;
  const expression = outerExpression(fn);
  const call = expression.parent;
  if (!call || !isCallExpression(call)) return false;
  if (call.expression === expression) return true;
  const signature = checker.getResolvedSignature(call);
  const owner = signature.declaration?.resolve();
  if (!owner || !isFunctionDeclaration(owner) || !owner.body || owner.asteriskToken
    || owner.modifiers?.some(m => m.kind === SyntaxKind.AsyncKeyword)
    || symbols.valueSymbol(call.expression)?.valueDeclaration?.resolve() !== owner) return false;
  const parameter = signature.getParameters()[call.arguments.findIndex(arg => arg === expression)];
  const declaration = parameter?.valueDeclaration?.resolve();
  if (!declaration || !isParameterDeclaration(declaration) || !isIdentifier(declaration.name)) return false;
  const binding = symbols.raw(declaration.name);
  if (!binding) return false;
  let invoked = false;
  for (const handle of checker.getReferencesToSymbolInFile(owner.getSourceFile().fileName, binding)) {
    const ref = handle.resolve();
    if (ref === declaration.name) continue;
    if (!ref || !isIdentifier(ref) || !directInvocation(ref)) return false;
    let enclosing = ref.parent;
    while (enclosing && !isFunctionLikeDeclaration(enclosing) && !isClassLikeDeclaration(enclosing)) enclosing = enclosing.parent;
    if (enclosing !== owner) return false;
    invoked = true;
  }
  return invoked;
}

// Require distinct, ordered statements within the block that creates the
// binding. A loop containing both operations could execute them in reverse.
function beforeEscape(source: Node, use: Expression, escape: CallOrNewExpression,
  checker: Checker, symbols: References) {
  if (use.end > escape.pos || !isIdentifier(use)) return false;
  const declaration = outerExpression(source).parent;
  if (!declaration || !isVariableDeclaration(declaration) || !(declaration.parent.flags & NodeFlags.Const)) return false;
  const block = declaration.parent.parent.parent;
  if (!block || !isBlock(block)) return false;
  function statement(node: Node) {
    for (let current: Node | undefined = node; current; current = current.parent) {
      if (isClassLikeDeclaration(current)
        || isFunctionLikeDeclaration(current) && !synchronousArgument(current, checker, symbols)) return;
      if (current.parent === block) return current;
    }
  }
  const first = statement(use), last = statement(escape);
  return !!first && !!last && first.end <= last.pos;
}

// Track assigned properties separately from their receivers. An assignment to
// one array's method must not invalidate every use of that library declaration.
export function writtenMembers(checker: Checker, index: TypeScriptDeclarationIndex, symbols: References) {
  const declarations = new Set<Node>();
  const globals = new Set<number>();
  const namespace = checker.resolveName("globalThis", SymbolFlags.Value);
  const symbolConstructor = checker.resolveName("Symbol", SymbolFlags.Value);
  const replacedKeys = new Set<string>();
  let unknownGlobal = false;
  function globalChanged(symbol: Symbol) {
    return unknownGlobal || globals.has(symbol.id);
  }
  const receivers = new Map<Node, Set<string | undefined>>();
  const inputs = new Map<ParameterDeclaration, Set<Node>>();
  const exposed = new Map<Node, { site: CallOrNewExpression; type: Type }[]>();
  function identity(expression: Expression) {
    const source = symbols.copySource(expression);
    return isIdentifier(source) || isAccessExpression(source)
      ? symbols.valueSymbol(source)?.valueDeclaration?.resolve() ?? source : source;
  }
  function recordGlobal(receiverSymbol: Symbol | undefined, key: string | undefined) {
    if (namespace && receiverSymbol?.id === namespace.id) {
      const global = key && checker.resolveName(key, SymbolFlags.Value);
      if (global) globals.add(global.id);
      else if (!key) unknownGlobal = true;
    }
    if (symbolConstructor && receiverSymbol?.id === symbolConstructor.id) {
      const property = key && checker.getPropertyOfType(checker.getTypeOfSymbol(symbolConstructor), key);
      const type = property && checker.getTypeOfSymbol(property);
      if (type && type.isUniqueESSymbolType()) replacedKeys.add(type.escapedName);
      else if (!key) replacedKeys.add("*");
    }
  }
  function record(receiver: Node, key: string | undefined) {
    const keys = receivers.get(receiver) ?? new Set<string | undefined>();
    if (keys.has(key)) return;
    keys.add(key);
    receivers.set(receiver, keys);
    const branches = branchValues(receiver);
    if (branches) {
      for (const branch of branches) record(identity(branch), key);
    } else if (isIdentifier(receiver) || isAccessExpression(receiver) || isVariableDeclaration(receiver)) {
      const value = isVariableDeclaration(receiver) ? receiver.name : receiver;
      if (isIdentifier(value) || isAccessExpression(value)) recordGlobal(symbols.valueSymbol(value), key);
    } else if (isParameterDeclaration(receiver)) {
      if (receiver.initializer) record(identity(receiver.initializer), key);
      for (const input of inputs.get(receiver) ?? []) record(input, key);
    } else if (isPropertyAssignment(receiver)) {
      record(identity(receiver.initializer), key);
    } else if (isShorthandPropertyAssignment(receiver) && isIdentifier(receiver.name)) {
      record(identity(receiver.name), key);
    } else {
      const copy = constantMember(receiver);
      if (copy) {
        const type = symbols.receiverType(copy.receiver);
        const property = symbols.property(type, copy.key)?.valueDeclaration?.resolve();
        if (property) record(property, key);
      }
    }
  }
  // A single observed call can expose a mutation, even when other callers
  // are unknown. Propagate in either traversal order, including across files.
  function observe(parameter: ParameterDeclaration, input: Node) {
    const sources = inputs.get(parameter) ?? new Set<Node>();
    sources.add(input);
    inputs.set(parameter, sources);
    for (const key of receivers.get(parameter) ?? []) record(input, key);
  }
  for (const { statements } of index.sourceFiles()) {
    const names: Node[] = [];
    const calls: CallOrNewExpression[] = [];
    walkTypeScriptNodes(statements, node => {
      if (isCallExpression(node) || isNewExpression(node)) {
        let callee = unwrapExpression(node.expression);
        for (let access = staticMemberAccess(callee); access; access = staticMemberAccess(callee)) {
          names.push(access.name);
          callee = unwrapExpression(access.receiver);
        }
        if (isIdentifier(callee)) names.push(callee);
        if (node.arguments?.length) calls.push(node);
        for (const arg of node.arguments ?? []) {
          const value = unwrapExpression(arg);
          if (isIdentifier(value)) names.push(value);
        }
      }
      if (isIdentifier(node) && bindingAccess(node).includes("WRITES")) {
        const binding = symbols.valueSymbol(node);
        if (binding) globals.add(binding.id);
      }
      if (!isAccessExpression(node) || !accessKinds(node).includes("WRITES")) return;
      const receiver = symbols.copySource(node.expression);
      const key = staticMemberAccess(node)?.key;
      // A prototype assignment affects fresh instances too. Track the actual member declarations.
      if ((staticMemberAccess(receiver)?.key === "prototype" || receiver.kind === SyntaxKind.ThisKeyword)
        && isElementAccessExpression(node)) {
        const symbol = index.keys.key(node.argumentExpression);
        const type = symbols.receiverType(receiver);
        const members = symbol ? [symbols.property(type, symbol.key)] : !key ? checker.getPropertiesOfType(type) : [];
        for (const member of members) {
          for (const handle of member?.declarations ?? []) {
            const declaration = handle.resolve();
            if (declaration) declarations.add(declaration);
          }
        }
      }
      const { binding, member } = resolveExpressionBinding(node, checker);
      record(identity(node.expression), member?.key);
      const handles = binding?.declarations ?? checker.getTypeAtLocation(node.expression).getSymbol()?.declarations ?? [];
      for (const handle of handles) {
        const declaration = handle.resolve();
        if (declaration) declarations.add(declaration);
      }
    });
    symbols.preload(names);
    for (const call of calls) {
      let signature;
      for (const [position, arg] of (call.arguments ?? []).entries()) {
        const value = unwrapExpression(arg);
        if (!isIdentifier(value) && !isObjectLiteralExpression(value) && !isArrayLiteralExpression(value)
          && !branchValues(value) && !staticMemberAccess(value)) continue;
        const input = identity(value);
        const stored = isObjectLiteralExpression(input) || isArrayLiteralExpression(input) || isNewExpression(input)
          || isCallExpression(input);
        if (!stored && !isParameterDeclaration(input) && !branchValues(input)
          && !isPropertyAssignment(input) && !isShorthandPropertyAssignment(input)
          && !(namespace && isIdentifier(input) && symbols.valueSymbol(input)?.id === namespace.id)) continue;
        signature ??= checker.getResolvedSignature(call);
        const owner = signature.declaration?.resolve();
        const formal = signature.getParameters()[position];
        if (owner && isFunctionLikeDeclaration(owner) && owner.body) {
          const parameter = formal?.valueDeclaration?.resolve();
          if (parameter && isParameterDeclaration(parameter) && !parameter.dotDotDotToken) observe(parameter, input);
        } else if (isObjectLiteralExpression(input) || (stored && !formal)) {
          record(input, undefined);
        } else if (stored && !(symbols.receiverType(input).flags & TypeFlags.Primitive)) {
          // A const binding does not freeze the value. For a library instance
          // passed to an opaque API, check which members the parameter exposes.
          // For example, an Iterable view of a Map does not expose its lookup.
          const views = exposed.get(input) ?? [];
          views.push({ site: call, type: checker.getNonNullableType(checker.getTypeOfSymbol(formal)) });
          exposed.set(input, views);
        }
      }
    }
  }
  function changed(expression: Expression, key: string, property?: Node) {
    if (key.startsWith("__@") && (replacedKeys.has(key) || replacedKeys.has("*")
      || symbolConstructor && globalChanged(symbolConstructor))) return true;
    const source = identity(expression);
    for (const { site, type } of exposed.get(source) ?? []) {
      if ((type.flags & TypeFlags.Any || symbols.property(type, key))
        && !beforeEscape(source, expression, site, checker, symbols)) return true;
    }
    const keys = receivers.get(source);
    return !!(keys?.has(key) || keys?.has(undefined) || property && (declarations.has(property) || declarations.has(expression)));
  }
  return Object.assign(changed, { globalChanged });
}
