import type { Checker, Symbol } from "typescript/sync";
import { assignmentPropertyBinding } from "../../syntax/typescript-destructuring.ts";
import { findLiteralMemberBinding, resolveAlias } from "../../syntax/typescript-bindings.ts";
import type { ValueReference } from "./typescript-value-references.ts";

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
