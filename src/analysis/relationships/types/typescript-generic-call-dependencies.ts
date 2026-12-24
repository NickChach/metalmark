import type { CallExpression, Node, SignatureDeclaration, TypeNode } from "typescript/ast";
import {
  isIdentifier, isIndexedAccessTypeNode, isParenthesizedTypeNode, isSignatureDeclaration, isSpreadElement, isTypeReferenceNode,
} from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";
import { indexedBinding, literalKeys } from "../../syntax/typescript-indexed-access.ts";
import { walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";

interface IndexedParameter {
  typeParameter: number;
  parameter: number;
  object: Type;
}

function unwrapType(type: TypeNode) {
  while (isParenthesizedTypeNode(type)) type = type.type;
  return type;
}

function indexedParameters(signature: SignatureDeclaration, checker: Checker): IndexedParameter[] {
  const { typeParameters, type } = signature;
  if (!typeParameters?.length) return [];
  const parameters = signature.parameters.filter(({ name }) => !isIdentifier(name) || name.text !== "this");
  const bindings = checker.getSymbolAtLocation(typeParameters.map(parameter => parameter.name));
  const parameterTypes = parameters.map(parameter => parameter.type && unwrapType(parameter.type));
  const annotations = [...parameterTypes, type].filter(node => node !== undefined);
  const accesses: IndexedParameter[] = [];
  walkTypeScriptNodes(annotations, node => {
    if (!isIndexedAccessTypeNode(node)) return;
    const key = unwrapType(node.indexType);
    if (!isTypeReferenceNode(key)) return;
    const binding = checker.getSymbolAtLocation(key.typeName);
    if (!binding) return;
    const typeParameter = bindings.findIndex(candidate => candidate?.id === binding.id);
    if (typeParameter === -1) return;
    const positions = parameterTypes.flatMap((annotation, position) =>
      !parameters[position].dotDotDotToken && !!annotation && isTypeReferenceNode(annotation)
      && checker.getSymbolAtLocation(annotation.typeName)?.id === binding.id ? [position] : []);
    const object = checker.getTypeFromTypeNode(node.objectType);
    // A type argument can also select a key without a corresponding value parameter.
    for (const parameter of positions.length ? positions : [-1]) accesses.push({ typeParameter, parameter, object });
  });
  return accesses;
}

/** Follow a selected signature's T[K] through an explicit type argument or an instantiated key parameter. */
export function genericCallDependencies(checker: Checker, index: TypeScriptDeclarationIndex) {
  const accessesBySignature = new Map<Node, IndexedParameter[]>();
  return function* dependencies(call: CallExpression) {
    const signature = checker.getResolvedSignature(call);
    const declaration = signature?.declaration?.resolve();
    if (!signature || !declaration || !isSignatureDeclaration(declaration)) return;
    let accesses = accessesBySignature.get(declaration);
    if (!accesses) {
      accesses = indexedParameters(declaration, checker);
      accessesBySignature.set(declaration, accesses);
    }
    if (!accesses.length) return;
    const parameters = signature.getParameters();
    const emitted = new Map<Node, Set<string>>();
    for (const { object, typeParameter, parameter } of accesses) {
      const explicit = call.typeArguments?.[typeParameter];
      const argument = call.arguments[parameter];
      if (!explicit && (!argument || call.arguments.slice(0, parameter + 1).some(isSpreadElement))) continue;
      const site = explicit ?? argument;
      const binding = parameters[parameter];
      const type = explicit ? checker.getTypeFromTypeNode(explicit) : binding && checker.getTypeOfSymbol(binding);
      if (!type) continue;
      // On an invalid call the compiler can fall back to the full constraint.
      // Only report keys that the supplied argument can actually select.
      const actual = explicit ? undefined : checker.getTypeAtLocation(argument);
      const actualKeys = actual && new Set(literalKeys(actual));
      for (const key of literalKeys(type)) {
        if (actualKeys && !actualKeys.has(key)) continue;
        const target = index.resolveIndexedMember(indexedBinding(checker, object, key));
        if (!target || emitted.get(site)?.has(target.id)) continue;
        const targets = emitted.get(site) ?? new Set<string>();
        targets.add(target.id);
        emitted.set(site, targets);
        yield { target, site };
      }
    }
  };
}
