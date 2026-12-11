import { type Checker, IndexKind, type Symbol, type Type } from "typescript/sync";
import type { Expression } from "typescript/ast";
import { findLiteralMemberBinding, resolveAlias } from "../../syntax/typescript-bindings.ts";
import type { ValueReference } from "./typescript-value-references.ts";

export function assignmentPropertyBinding(
  checker: Checker, source: Expression, path: readonly (string | number)[], key: string,
) {
  let type: Type | undefined = checker.getTypeAtLocation(source);
  for (const segment of path) {
    const receiver = checker.getNonNullableType(type);
    type = checker.getTypeOfPropertyOfType(receiver, String(segment));
    if (!type && typeof segment === "number") type = checker.getIndexTypeOfType(receiver, IndexKind.Number);
    if (!type) return;
  }
  return checker.getPropertyOfType(checker.getNonNullableType(type), key);
}

export function* bindValueReferences(references: readonly ValueReference[], checker: Checker) {
  const ordinary = references.filter(({ kind }) => kind === "name" || kind === "member");
  const bindings = ordinary.length ? checker.getSymbolAtLocation(ordinary.map(({ name }) => name)) : [];
  const bindingByReference = new Map(ordinary.map((reference, position) => [reference, bindings[position]]));
  for (const reference of references) {
    let binding: Symbol | undefined;
    switch (reference.kind) {
      case "destructured":
        binding = checker.getPropertyOfType(checker.getTypeAtLocation(reference.pattern), reference.key);
        break;
      case "assignment-property":
        binding = assignmentPropertyBinding(checker, reference.source, reference.path, reference.key);
        break;
      case "shorthand":
        binding = checker.getShorthandAssignmentValueSymbol(reference.expression);
        break;
      case "name":
      case "member":
        binding = bindingByReference.get(reference);
        if (!binding && reference.kind === "member") binding = findLiteralMemberBinding(checker, reference);
    }
    const target = resolveAlias(checker, binding);
    if (target) yield { reference, target };
  }
}
