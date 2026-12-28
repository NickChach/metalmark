import { NodeFlags, SyntaxKind, type CallOrNewExpression, type Expression } from "typescript/ast";
import {
  isArrayBindingPattern, isArrayLiteralExpression, isBinaryExpression, isBindingElement, isBlock, isCallExpression,
  isForOfStatement, isIdentifier, isNewExpression, isParameterDeclaration, isPropertyDeclaration,
  isPrefixUnaryExpression, isSignatureDeclaration, isThisTypeNode, isVariableDeclaration,
} from "typescript/ast/is";
import { IndexKind, isIntersectionType, isObjectType, isTupleType, isUnionType, SymbolFlags, TypeFlags, type NodeHandle, type Type } from "typescript/sync";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { staticMemberAccess, unwrapExpression } from "../../syntax/typescript-ast.ts";
import type { CallDestination } from "./call-destination.ts";
import { callBinding, type Invocation } from "./typescript-call-targets.ts";
import { constantMember, unchangedBinding } from "./typescript-call-references.ts";
import { callValues } from "./typescript-call-values.ts";

type Binding = ReturnType<typeof callBinding>;
type Classify = (binding: Binding, call: Invocation) => CallDestination;
const standard = { destination: "standard-library", evidence: { basis: "receiver" } } as const;

function primitive(type: Type): boolean {
  if (isUnionType(type)) return type.getTypes().every(primitive);
  if (isIntersectionType(type)) return type.getTypes().some(primitive);
  return !!(type.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike));
}

/** Establish a producing value before consulting the member declaration. */
export function callReceivers({ project: { checker, program } }: TypeScriptProjectContext,
  index: TypeScriptDeclarationIndex, classify: Classify) {
  const values = callValues(checker, index);
  const active = new Set<Expression>();

  function sameLibrary(a: NodeHandle, b: NodeHandle) {
    const left = program.getSourceFileMetadata(a.path);
    const right = program.getSourceFileMetadata(b.path);
    if (left?.isDefaultLibrary) return right?.isDefaultLibrary;
    return left?.isFromExternalLibrary && right?.isFromExternalLibrary && (a.path === b.path
      || !!left.packageJsonDirectory && left.packageJsonDirectory === right.packageJsonDirectory);
  }

  function libraryType(type: Type, source: NodeHandle): boolean {
    if (isIntersectionType(type)) {
      const parts = type.getTypes();
      return parts.every(isObjectType) && parts.some(part => libraryType(part, source));
    }
    const symbol = isObjectType(type) && type.getSymbol();
    return !!symbol && !!(symbol.flags & (SymbolFlags.Class | SymbolFlags.Interface))
      && symbol.declarations.some(d => sameLibrary(d, source));
  }

  function fieldAccess(value: Expression) {
    if (!isIdentifier(value)) return staticMemberAccess(value);
    const handle = values.valueSymbol(value)?.valueDeclaration;
    const declaration = handle && isBindingElement.Handle(handle) && handle.resolve();
    if (declaration) return constantMember(declaration);
  }

  // An empty fallback cannot contribute an element. Follow a temporary
  // collection only when its other uses are limited to truth checks.
  function iterationSource(expression: Expression) {
    let input = unwrapExpression(expression);
    if (isBinaryExpression(input) && (input.operatorToken.kind === SyntaxKind.QuestionQuestionToken
      || input.operatorToken.kind === SyntaxKind.BarBarToken)) {
      const fallback = unwrapExpression(input.right);
      if (!isArrayLiteralExpression(fallback) || fallback.elements.length) return;
      input = unwrapExpression(input.left);
    }
    if (isIdentifier(input)) {
      const symbol = values.valueSymbol(input);
      const variable = symbol?.valueDeclaration?.resolve();
      if (!symbol || !variable || !isVariableDeclaration(variable) || !variable.initializer
        || !(variable.parent.flags & NodeFlags.Const) || !isIdentifier(variable.name)
        || variable.getSourceFile() !== input.getSourceFile() || !isBlock(variable.parent.parent.parent)) return;
      for (const handle of checker.getReferencesToSymbolInFile(input.getSourceFile().fileName, symbol)) {
        const use = handle.resolve();
        if (use === variable.name || use === input) continue;
        if (!use?.parent || !isPrefixUnaryExpression(use.parent) || use.parent.operator !== SyntaxKind.ExclamationToken) return;
      }
      input = unwrapExpression(variable.initializer);
    }
    // A wrapper may return its callback's direct result. Stop at any
    // intermediate storage where the elements could have been replaced.
    const seen = new Set<Expression>();
    while (isCallExpression(input) && !seen.has(input)) {
      seen.add(input);
      const next = values.result(input);
      if (!next) return input;
      input = unwrapExpression(next);
    }
  }

  function receiver({ receiver: expression, key }: NonNullable<Binding["access"]>, target: NodeHandle): CallDestination | undefined {
    if (values.changed(expression, key)) return;
    const value = values.origin(expression);
    if (active.has(value)) return;
    active.add(value);
    try {
      if (isBinaryExpression(value) && value.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken
        && isObjectType(values.receiverType(expression))) {
        return receiver({ receiver: value.right, key }, target);
      }
      const options = values.alternatives(value);
      if (!options?.length) return identify(value, key, target);
      let common: CallDestination | undefined;
      for (const part of options) {
        const result = receiver({ receiver: part, key }, target);
        if (!result || (common && (common.destination !== result.destination
          || common.evidence?.module !== result.evidence?.module || common.evidence?.package !== result.evidence?.package))) return;
        common = result;
      }
      return common;
    } finally {
      active.delete(value);
    }
  }

  function identify(value: Expression, key: string, target: NodeHandle): CallDestination | undefined {
    const type = values.receiverType(value);
    const native = program.getSourceFileMetadata(target.path)?.isDefaultLibrary;
    // An assertion can supply an unrelated method that the actual value does not declare.
    const actual = values.property(type, key);
    if (!actual?.declarations.length || !actual.declarations.every(d => sameLibrary(d, target))) return;
    if (isIdentifier(value)) {
      const handle = values.valueSymbol(value)?.valueDeclaration;
      if (native && handle && (isParameterDeclaration.Handle(handle) || isBindingElement.Handle(handle))) {
        const rest = handle.resolve();
        // Even when the input is injected, a rest binding creates a new array.
        if (rest?.dotDotDotToken && (isParameterDeclaration(rest) || isArrayBindingPattern(rest.parent))
          && rest.name && isIdentifier(rest.name) && (checker.isArrayType(type) || isTupleType(type))
          && unchangedBinding(rest.name, checker)) return standard;
      }
      if (!native && handle && isVariableDeclaration.Handle(handle)) {
        const item = handle.resolve();
        const loop = item?.parent.parent;
        if (loop && isForOfStatement(loop) && !loop.awaitModifier && item && (item.parent.flags & NodeFlags.Const)) {
          const input = iterationSource(loop.expression);
          if (input) return produced(input, target, "receiver", key);
        }
      }
    }
    if (native) {
      if (isArrayLiteralExpression(value) || value.kind === SyntaxKind.RegularExpressionLiteral || primitive(type)) return standard;
      // Invoking a concrete async function or generator constructs the native
      // wrapper irrespective of the function's returned or yielded values.
      if (isCallExpression(value) && values.nativeResult(value) && libraryType(type, target)) return standard;
      if (isIdentifier(value)) {
        const global = values.valueSymbol(value);
        // The compiler's synthetic global namespace has no source declaration.
        if (global && (global.flags & SymbolFlags.Module) && !global.declarations.length
          && checker.getMemberInModuleExports(global, key)?.declarations.some(d =>
            d.path === target.path && d.index === target.index)) return standard;
        if (global?.valueDeclaration && sameLibrary(global.valueDeclaration, target)
          && global.declarations.every(d => {
            const info = program.getSourceFileMetadata(d.path);
            return info?.isDefaultLibrary || info?.isFromExternalLibrary;
          })) return standard;
      }
    }
    if (!isNewExpression(value) && !isCallExpression(value)) {
      const access = fieldAccess(value);
      if (!access) return;
      const owner = values.receiverType(access.receiver);
      const field = values.property(owner, access.key)?.valueDeclaration;
      if (!field || !sameLibrary(field, target) || !isPropertyDeclaration.Handle(field)) return;
      const property = field.resolve();
      if (!property?.type || !property.modifiers?.some(m => m.kind === SyntaxKind.ReadonlyKeyword)) return;
      // Check the field as declared. A readonly slot of type T can still hold an injected value.
      if (!libraryType(checker.getNonNullableType(checker.getTypeFromTypeNode(property.type)), field)) return;
      return receiver(access, field);
    }
    if (isPropertyDeclaration.Handle(target) && actual.valueDeclaration && value.arguments?.length) {
      const field = checker.getNonNullableType(checker.getTypeOfSymbol(actual));
      if (value.arguments.some(arg => checker.isTypeAssignableTo(checker.getTypeAtLocation(arg), field))) return;
    }
    return produced(value, target, "receiver");
  }

  function produced(value: CallOrNewExpression, target: NodeHandle,
    basis: "receiver" | "factory-result", elementKey?: string): CallDestination | undefined {
    const producer = callBinding(value, checker, index);
    const source = producer.target?.valueDeclaration;
    if (!source || !sameLibrary(source, target)) return;
    const native = program.getSourceFileMetadata(target.path)?.isDefaultLibrary;
    if (isCallExpression(value)) {
      // Inspect the uninstantiated return. A generic T can be supplied by the caller
      // even when a particular use of T happens to have a library type.
      const selected = checker.getResolvedSignature(value).declaration;
      const declaration = selected?.resolve();
      if (!selected || !declaration || !sameLibrary(selected, source)) return;
      if (elementKey !== undefined || !isSignatureDeclaration(declaration) || !declaration.type || !isThisTypeNode(declaration.type)) {
        const result = checker.getNonNullableType(checker.getSignatureFromDeclaration(declaration).getReturnType());
        let output = result;
        if (elementKey !== undefined) {
          if (!checker.isArrayType(result)) return;
          const item = checker.getIndexTypeOfType(result, IndexKind.Number);
          if (!item || !values.property(item, elementKey)?.declarations.some(d =>
            d.path === target.path && d.index === target.index)) return;
          output = item;
        }
        if (!libraryType(output, source)) return;
        // Even a concrete API can forward a compatible input unchanged.
        if (!native && value.arguments.some(arg => {
          const input = checker.getTypeAtLocation(arg);
          return checker.isTypeAssignableTo(input, result) || output !== result && checker.isTypeAssignableTo(input, output);
        })) return;
      }
    }
    const { destination, evidence } = classify(producer, value);
    if (native && destination === "standard-library") return standard;
    if (!native && (destination === "node-builtin" || destination === "external-dependency")) {
      return { destination, evidence: { ...evidence, basis } };
    }
  }
  return { receiver, produced };
}
