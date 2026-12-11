import type { Node } from "typescript/ast";
import { isIndexedAccessTypeNode, isLiteralTypeNode, isParenthesizedTypeNode, isUnionTypeNode } from "typescript/ast/is";
import type { Checker, Type } from "typescript/sync";

/** Only literal keys spelled directly inside the index are safe to edit in place. */
export function indexedObject(node: Node) {
  if (!node.parent || !isLiteralTypeNode(node.parent) || node.parent.literal !== node) return;
  let index: Node = node.parent;
  while (index.parent && (isParenthesizedTypeNode(index.parent) || isUnionTypeNode(index.parent))) index = index.parent;
  const access = index.parent;
  if (access && isIndexedAccessTypeNode(access) && access.indexType === index) return access.objectType;
}

export function* literalKeys(type: Type) {
  for (const key of type.isUnionType() ? type.getTypes() : [type]) {
    if (key.isStringLiteralType() || key.isNumberLiteralType()) yield key.value;
  }
}

export function indexedBinding(checker: Checker, object: Type, key: string | number) {
  return checker.getPropertyOfType(object, String(key));
}
