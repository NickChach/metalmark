import { NodeFlags, SpanMapFidelity, type Identifier, type Node } from "typescript/ast";
import {
  isAccessorDeclaration, isNamedTupleMember, isIdentifier, isMethodDeclaration, isMethodSignatureDeclaration, isParameterDeclaration, isPropertyAssignment,
  isPropertySignatureDeclaration, isShorthandPropertyAssignment, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, NodeHandle, Symbol } from "typescript/sync";
import type { MappedSource } from "../../project/content-mappers/source-mappings.ts";
import { staticPropertyName, unwrapExpression, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { resolveAlias } from "../syntax/typescript-bindings.ts";
import { hasOriginalSyntax, nodeSpan } from "./source-locations.ts";

export function generatedBindings(checker: Checker) {
  const hidden = new Set<Node>();
  const names = new Set<string>();
  const ids = new Set<string>();
  const aliases = new Map<Node, Identifier>();
  const typeMembers = new WeakSet<Node>();

  // Anonymous type members and signature parameters can appear in the printer
  // without ever acquiring a top-level symbol or a dependency edge.
  function recordTypeMembers(mapping: MappedSource) {
    walkTypeScriptNodes(mapping.source.statements, node => {
      if (!isAccessorDeclaration(node) && !isNamedTupleMember(node)
        && !isParameterDeclaration(node) && !isPropertySignatureDeclaration(node) && !isMethodSignatureDeclaration(node)
        && !isPropertyAssignment(node) && !isShorthandPropertyAssignment(node) && !isMethodDeclaration(node)) return;
      const name = staticPropertyName(node.name);
      if (!name || hasOriginalSyntax(mapping, name.name)) return;
      names.add(name.key);
      typeMembers.add(node);
    });
  }

  function isGeneratedTypeMember(declarations: readonly NodeHandle[]) {
    return declarations.some(handle => {
      const declaration = handle.resolve();
      return declaration && typeMembers.has(declaration);
    });
  }

  function record({ source, spans }: MappedSource, node: Node, name: Node, id: string) {
    ids.add(id);
    hidden.add(node);
    if (isIdentifier(name)) names.add(name.text);
    // Disabled or partially mapped declarations are not transparent aliases.
    if (!isVariableDeclaration(node) || !isIdentifier(node.name) || !node.initializer
      || !(node.parent.flags & NodeFlags.Const)
      || spans?.virtualToOriginalSpan(nodeSpan(source, node)).fidelity !== SpanMapFidelity.None) return;
    const value = unwrapExpression(node.initializer);
    if (isIdentifier(value)) aliases.set(node, value);
  }

  function resolveValue(binding: Symbol | undefined) {
    if (!aliases.size) return binding;
    let seen: Set<Node> | undefined;
    while (binding?.valueDeclaration && isVariableDeclaration.Handle(binding.valueDeclaration) && binding.declarations.length === 1) {
      const node = binding.valueDeclaration.resolve();
      const value = node && aliases.get(node);
      if (!node || !value) break;
      seen ??= new Set();
      if (seen.has(node)) return;
      seen.add(node);
      binding = resolveAlias(checker, checker.getSymbolAtLocation(value));
    }
    return binding;
  }

  return { hidden, record, recordTypeMembers, isGeneratedTypeMember, resolveValue, names, ids };
}
