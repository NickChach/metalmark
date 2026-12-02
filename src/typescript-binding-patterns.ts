import type { BindingElement, BindingName, Identifier, Node, VariableDeclaration } from "typescript/ast";
import { isBindingElement, isIdentifier } from "typescript/ast/is";

export function* bindingIdentifiers(binding: BindingName): Iterable<Identifier> {
  const pending = [binding];
  for (let name = pending.pop(); name; name = pending.pop()) {
    if (isIdentifier(name)) {
      if (name.text) yield name;
      continue;
    }
    const { elements } = name;
    for (let index = elements.length - 1; index >= 0; index--) {
      const element = elements[index];
      if (element.name) pending.push(element.name);
    }
  }
}

function isWithinBindingPattern(pattern: Node, root: BindingName): boolean {
  for (let current = pattern; ; ) {
    if (current === root) return true;
    const binding = current.parent;
    if (!binding || !isBindingElement(binding) || binding.name !== current || !binding.parent) return false;
    current = binding.parent;
  }
}

export function bindingElementOwners<Owner extends { name: string }>(
  element: BindingElement,
  root: BindingName,
  owners: readonly Owner[],
): readonly Owner[] | undefined {
  if (!element.name || !element.parent || !isWithinBindingPattern(element.parent, root)) return;
  const names = new Set(Array.from(bindingIdentifiers(element.name), identifier => identifier.text));
  return owners.filter(owner => names.has(owner.name));
}

export function bindingSiteOwners<Owner extends { name: string }>(
  site: Node,
  declaration: VariableDeclaration,
  owners: readonly Owner[],
): readonly Owner[] {
  for (let child = site; child !== declaration && child.parent; child = child.parent) {
    const element = child.parent;
    if (isBindingElement(element) && (element.initializer === child || element.propertyName === child)) {
      const elementOwners = bindingElementOwners(element, declaration.name, owners);
      if (elementOwners) return elementOwners;
    }
  }
  return owners;
}
