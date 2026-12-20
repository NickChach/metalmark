import { SpanMapFeature, SpanMapFidelity, type Node } from "typescript/ast";
import { isVariableDeclaration } from "typescript/ast/is";
import { fileNode, getSymbolIdentity } from "../../graph/source-identity.ts";
import type { MappedSource, SourceMappings } from "../../project/content-mappers/source-mappings.ts";
import type { SourceDeclarations, TopLevelSymbol, TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
import type { ReportedSymbol } from "../symbols/typescript-inferred-types.ts";
import type { ParameterSignature } from "../symbols/typescript-parameters.ts";
import { nodeSpan, originalSite, originalSpan, type CompilerSite } from "./source-locations.ts";

function declarationLocation(
  mapping: MappedSource, { node, nameNode }: SourceDeclarations["symbolDeclarations"][number],
  declarations: SourceDeclarations["declarations"], visible: ReadonlySet<Node>,
) {
  // A copied property under a synthetic container cannot establish a qualified application name.
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (declarations.has(parent) && !visible.has(parent)) return;
  }
  const { source, declarationFeature } = mapping;
  const name = nodeSpan(source, nameNode);
  const start = isVariableDeclaration(node) ? node.parent.getStart(source) : node.getStart(source);
  // A reference copied into a generated "const" or "function" is not a declaration.
  const header = originalSpan(mapping, { pos: start, end: name.end }, declarationFeature);
  if (header?.fidelity === SpanMapFidelity.Exact) return mapping.originalLocation(header.range.pos + name.pos - start);
}

/** Leave compiler declarations available to the checker, even when they have no public identity. */
export function mappedDeclarations(index: TypeScriptDeclarationIndex, { directory, mapped }: SourceMappings) {
  const relocated = new Map<string, string | undefined>();
  const originals = new Map<string, { symbol: TopLevelSymbol; canInfer: boolean }>();
  const representatives = new Set(index.symbols);
  for (const { file, declarations, symbolDeclarations } of index.sourceFiles()) {
    const mapping = mapped.get(file);
    if (!mapping) continue;
    relocated.set(fileNode(file).id, fileNode(mapping.file).id);
    const visible = new Set<Node>();
    for (const declaration of symbolDeclarations) {
      const { symbol, node } = declaration;
      const location = declarationLocation(mapping, declaration, declarations, visible);
      if (!location) {
        if (!relocated.has(symbol.id)) relocated.set(symbol.id, undefined);
        continue;
      }
      visible.add(node);
      if (originals.has(symbol.id) && !representatives.has(symbol)) continue;
      const identity = getSymbolIdentity(directory, { ...symbol, file: mapping.path });
      relocated.set(symbol.id, identity.id);
      // A generated initializer or function body can infer a purely synthetic type.
      const span = originalSpan(mapping, nodeSpan(mapping.source, node), SpanMapFeature.References);
      const canInfer = representatives.has(symbol) && span?.fidelity === SpanMapFidelity.Exact;
      originals.set(symbol.id, { symbol: { ...symbol, ...identity, ...location }, canInfer });
    }
  }

  function publicId(id: string) {
    return relocated.has(id) ? relocated.get(id) : id;
  }

  function symbols(input: readonly ReportedSymbol[]) {
    const seen = new Set<string>();
    const result: ReportedSymbol[] = [];
    for (const symbol of input) {
      if (!mapped.has(symbol.file)) {
        result.push(symbol);
        continue;
      }
      const original = originals.get(symbol.id);
      if (!original || seen.has(original.symbol.id)) continue;
      seen.add(original.symbol.id);
      result.push(original.canInfer ? { ...symbol, ...original.symbol } : original.symbol);
    }
    return result;
  }

  function signatures(input: readonly (ParameterSignature & CompilerSite)[]) {
    const seen = new Set<string>();
    const result: ParameterSignature[] = [];
    for (const signature of input) {
      const mapping = mapped.get(signature.file);
      if (!mapping) {
        result.push(signature);
        continue;
      }
      const span = signature.compilerSpan;
      const original = span && originalSpan(mapping, span, mapping.declarationFeature);
      if (original?.fidelity !== SpanMapFidelity.Exact) continue;
      const site = originalSite(mapping, signature, original.range.pos);
      const ownerIds = site.ownerIds?.map(publicId).filter(id => id !== undefined);
      if (ownerIds?.length) site.ownerIds = ownerIds;
      else delete site.ownerIds;
      const key = JSON.stringify([site.file, site.line, site.column, site.name, site.kind]);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(site);
    }
    return result;
  }

  function texts(input: ReadonlyMap<string, string[]>) {
    const result = new Map<string, string[]>();
    for (const [id, text] of input) {
      const target = publicId(id);
      if (target && !result.has(target)) result.set(target, text);
    }
    return result;
  }

  return { publicId, relocated, originals, symbols, signatures, texts };
}

export type MappedDeclarations = ReturnType<typeof mappedDeclarations>;
