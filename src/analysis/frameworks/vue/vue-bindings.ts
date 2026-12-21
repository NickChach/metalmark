import { SpanMapFeature, type Identifier, type PathKey } from "typescript/ast";
import { isIdentifier, isShorthandPropertyAssignment } from "typescript/ast/is";
import { SignatureKind, type Checker } from "typescript/sync";
import type { MappedSource } from "../../../project/content-mappers/source-mappings.ts";
import type { MappedDeclarations } from "../../source-mapping/mapped-declarations.ts";
import { nodeSpan, originalSpan } from "../../source-mapping/source-locations.ts";
import type { TopLevelSymbol, TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { resolveAlias } from "../../syntax/typescript-bindings.ts";

interface Target {
  id: string;
  kind: TopLevelSymbol["kind"] | "component";
  allowsCall: boolean;
  isCallable(): boolean;
}

export function pascalCase(tag: string) {
  return tag.replace(/(^|-)(\w)/gu, (_, _dash, letter: string) => letter.toUpperCase());
}

/** Join authored tokens to the checker's bindings, never to a same-named local by spelling alone. */
export function vueBindings(
  mapping: MappedSource, components: ReadonlyMap<PathKey, string>, checker: Checker,
  index: TypeScriptDeclarationIndex, declarations: MappedDeclarations,
) {
  const { source } = mapping;
  const tokens: { node: Identifier; offset: number; allowsCall: boolean }[] = [];
  walkTypeScriptNodes(source.statements, node => {
    if (!isIdentifier(node)) return;
    const span = nodeSpan(source, node);
    const original = originalSpan(mapping, span, SpanMapFeature.References);
    if (!original) return;
    const { pos, end } = original.range;
    const text = source.originalText.slice(pos, end);
    if (text !== node.text && pascalCase(text) !== node.text) return;
    tokens.push({ node, offset: pos, allowsCall: !!originalSpan(mapping, span, SpanMapFeature.CallHierarchy) });
  });

  const bindings = tokens.length ? checker.getSymbolAtLocation(tokens.map(t => t.node)) : [];
  const targets = new Map<number, Target | undefined>();
  for (const [i, { node, offset, allowsCall }] of tokens.entries()) {
    const symbol = node.parent && isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : bindings[i];
    const binding = index.resolveValue(resolveAlias(checker, symbol));
    if (!binding) continue;
    for (const handle of binding.declarations) {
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
      });
    }
    // A loop or slot binding can shadow an Options API registration without
    // having a public declaration. Reserve its token to prevent name fallback.
    if (!targets.has(offset)) targets.set(offset, undefined);
  }
  return targets;
}

export type VueBindings = ReturnType<typeof vueBindings>;
