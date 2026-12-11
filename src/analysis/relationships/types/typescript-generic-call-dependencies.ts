import type { CallExpression, Node, SignatureDeclaration } from "typescript/ast";
import {
  isIdentifier, isIndexedAccessTypeNode, isSignatureDeclaration, isSpreadElement, isTypeReferenceNode,
} from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";
import { walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";

interface IndexedParameter {
  typeParameter: number;
  parameter: number;
  object: Type;
}

function indexedParameters(signature: SignatureDeclaration, checker: Checker): IndexedParameter[] {
  const { typeParameters, type } = signature;
  if (!typeParameters?.length) return [];
  const parameters = signature.parameters.filter(({ name }) => !isIdentifier(name) || name.text !== "this");
  const bindings = checker.getSymbolAtLocation(typeParameters.map(parameter => parameter.name));
  const parameterTypes = parameters.map(parameter => parameter.type);
  const annotations = [...parameterTypes, type].filter(node => node !== undefined);
  const accesses: IndexedParameter[] = [];
  walkTypeScriptNodes(annotations, node => {
    if (!isIndexedAccessTypeNode(node) || !isTypeReferenceNode(node.indexType)) return;
    const binding = checker.getSymbolAtLocation(node.indexType.typeName);
    if (!binding) return;
    const typeParameter = bindings.findIndex(candidate => candidate?.id === binding.id);
    if (typeParameter === -1) return;
    const parameter = parameterTypes.findIndex((annotation, position) =>
      !parameters[position].dotDotDotToken && !!annotation && isTypeReferenceNode(annotation)
      && checker.getSymbolAtLocation(annotation.typeName)?.id === binding.id);
    accesses.push({ typeParameter, parameter, object: checker.getTypeFromTypeNode(node.objectType) });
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
      const keys = type.isUnionType() ? type.getTypes() : [type];
      // On an invalid call the compiler can fall back to the full constraint.
      // Only report keys that the supplied argument can actually select.
      const actual = explicit ? undefined : checker.getTypeAtLocation(argument);
      const actualKeys = actual && new Set((actual.isUnionType() ? actual.getTypes() : [actual])
        .flatMap(key => key.isStringLiteralType() || key.isNumberLiteralType() ? [key.value] : []));
      for (const key of keys) {
        if (!key.isStringLiteralType() && !key.isNumberLiteralType()) continue;
        if (actualKeys && !actualKeys.has(key.value)) continue;
        const member = checker.getPropertyOfType(object, String(key.value));
        const target = index.resolveMember(member, "property") ?? index.resolveMember(member, "method");
        if (!target || emitted.get(site)?.has(target.id)) continue;
        const targets = emitted.get(site) ?? new Set<string>();
        targets.add(target.id);
        emitted.set(site, targets);
        yield { target, site };
      }
    }
  };
}
