import { NodeFlags, SpanMapFeature, type Node, type PathKey } from "typescript/ast";
import {
  isElementAccessExpression, isIdentifier, isPropertyAccessExpression, isPropertyAssignment, isPropertySignatureDeclaration,
  isNamespaceImport, isShorthandPropertyAssignment, isVariableDeclaration,
} from "typescript/ast/is";
import { SignatureKind, type Checker, type Symbol } from "typescript/sync";
import type { MappedSource } from "../../../project/content-mappers/source-mappings.ts";
import type { MappedDeclarations } from "../../source-mapping/mapped-declarations.ts";
import { hasOriginalSyntax, nodeSpan, originalSpan } from "../../source-mapping/source-locations.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { resolveAlias } from "../../syntax/typescript-bindings.ts";

export interface VueTarget {
  id: string;
  kind: TopLevelSymbol["kind"] | "component";
  allowsCall: boolean;
  isCallable(): boolean;
  componentId(): string | undefined;
  hasProperty(name: string, offset: number): boolean;
}

export function pascalCase(tag: string) {
  return tag.replace(/(^|-)(\w)/gu, (_, _dash, letter: string) => letter.toUpperCase());
}

/** Join authored tokens to the checker's bindings, never to a same-named local by spelling alone. */
export function vueBindings(
  mapping: MappedSource, components: ReadonlyMap<PathKey, string>, checker: Checker,
  index: TypeScriptDeclarationIndex, declarations: MappedDeclarations, offsets?: ReadonlyMap<number, number>,
) {
  const { source } = mapping;
  const tokens: { node: Node; offset: number; allowsCall: boolean }[] = [];
  walkTypeScriptNodes(source.statements, expression => {
    // The mapper copies a shorthand attribute to both a generated property
    // key and its value. Only the value can identify the authored dependency.
    if (expression.parent && isPropertyAssignment(expression.parent) && expression.parent.name === expression) return;
    const node = isElementAccessExpression(expression) ? staticMemberAccess(expression)?.name
      : isIdentifier(expression) ? expression : undefined;
    if (!node) return;
    const span = nodeSpan(source, node);
    const original = originalSpan(mapping, span, SpanMapFeature.References);
    if (!original) return;
    const pos = offsets?.get(original.range.pos) ?? original.range.pos;
    const text = source.originalText.slice(pos, pos + original.range.end - original.range.pos);
    if (text !== source.text.slice(span.pos, span.end) && (!isIdentifier(node) || pascalCase(text) !== node.text)) return;
    tokens.push({ node, offset: pos, allowsCall: !!originalSpan(mapping, span, SpanMapFeature.CallHierarchy) });
  });

  // Follow only immutable, authored aliases at render sites. Reads elsewhere
  // still belong to the alias variable itself.
  function componentId(binding: Symbol): string | undefined {
    const seen = new Set<Symbol["id"]>();
    while (binding.declarations.length === 1 && !seen.has(binding.id)) {
      seen.add(binding.id);
      const handle = binding.declarations[0];
      if (binding.name === "default") return components.get(handle.path);
      if (handle.path !== source.path || !isVariableDeclaration.Handle(handle)) return;
      const declaration = handle.resolve();
      if (!declaration?.initializer || !isIdentifier(declaration.name) || !(declaration.parent.flags & NodeFlags.Const)
        || !hasOriginalSyntax(mapping, declaration)) return;
      const value = unwrapExpression(declaration.initializer);
      let name;
      if (isIdentifier(value)) name = value;
      else if (isPropertyAccessExpression(value) && isIdentifier(value.expression)) {
        const receiver = checker.getSymbolAtLocation(value.expression);
        if (!receiver?.declarations.some(d => isNamespaceImport.Handle(d))) return;
        name = value.name;
      } else return;
      const next = resolveAlias(checker, checker.getSymbolAtLocation(name));
      if (!next) return;
      binding = next;
    }
  }

  // In ordinary scripts the generated template context can point at a member
  // of methods or setup's return object. Follow its authored value, keeping
  // explicit receiver accesses (e.g. form.title) on their own declaration.
  function exposedValue(node: Node, symbol: Symbol | undefined) {
    const access = node.parent;
    if (!access || !isPropertyAccessExpression(access) || access.name !== node || !isIdentifier(access.expression)
      || hasOriginalSyntax(mapping, access.expression) || symbol?.declarations.length !== 1) return symbol;
    const handle = symbol.declarations[0];
    if (handle.path !== source.path) return symbol;
    if (isShorthandPropertyAssignment.Handle(handle)) {
      const property = handle.resolve();
      if (property && hasOriginalSyntax(mapping, property)) return checker.getShorthandAssignmentValueSymbol(property);
    } else if (isPropertyAssignment.Handle(handle)) {
      const property = handle.resolve();
      if (property && hasOriginalSyntax(mapping, property)) {
        const value = unwrapExpression(property.initializer);
        if (isIdentifier(value)) return checker.getSymbolAtLocation(value);
      }
    }
    return symbol;
  }

  const bindings = tokens.length ? checker.getSymbolAtLocation(tokens.map(t => t.node)) : [];
  const targets = new Map<number, VueTarget | undefined>();
  // Inline defineProps members have no public graph ID. Keep their declaration
  // index within this compiler file so shadowing locals cannot match by name.
  const inlineMembers = new Map<number, number | undefined>();
  for (const [i, { node, offset, allowsCall }] of tokens.entries()) {
    const symbol = node.parent && isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : exposedValue(node, bindings[i]);
    const binding = index.resolveValue(resolveAlias(checker, symbol));
    if (!binding) continue;
    for (const handle of binding.declarations) {
      if (handle.path === source.path && isPropertySignatureDeclaration.Handle(handle)) {
        const ambiguous = inlineMembers.has(offset) && inlineMembers.get(offset) !== handle.index;
        inlineMembers.set(offset, ambiguous ? undefined : handle.index);
      }
      const component = binding.name === "default" && components.get(handle.path);
      const declaration = index.resolveVariable(handle) ?? index.resolveDeclaration(handle)?.symbol;
      const id = component || (declaration && declarations.publicId(declaration.id));
      const kind = component ? "component" : declaration?.kind;
      if (!id || !kind) continue;
      const previous = targets.get(offset);
      // A token may have many compiler copies. Conflicting public targets are ambiguous.
      if (targets.has(offset) && previous?.id !== id) targets.set(offset, undefined);
      else targets.set(offset, {
        id, kind, allowsCall: allowsCall || !!previous?.allowsCall,
        isCallable: () => checker.getSignaturesOfType(checker.getTypeOfSymbol(binding), SignatureKind.Call).length > 0,
        componentId: () => component || componentId(binding),
        hasProperty(name, offset) {
          const target = targets.get(offset);
          const inline = inlineMembers.get(offset);
          if (target ? target.kind !== "property" : inline === undefined) return false;
          const member = checker.getPropertyOfType(checker.getTypeOfSymbol(binding), name);
          if (!target) {
            return member?.declarations.length === 1 && member.declarations[0].path === source.path
              && member.declarations[0].index === inline;
          }
          const property = index.resolveMember(member, "property");
          return !!property && declarations.publicId(property.id) === target.id;
        },
      });
    }
    // A loop or slot binding can shadow an Options API registration without
    // having a public declaration. Reserve its token to prevent name fallback.
    if (!targets.has(offset)) targets.set(offset, undefined);
  }
  return targets;
}

export type VueBindings = ReturnType<typeof vueBindings>;
