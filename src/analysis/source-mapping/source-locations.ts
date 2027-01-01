import { SpanMapFeature, SpanMapFidelity, SpanMapKind, type Node, type ReadonlyTextRange, type SourceFile } from "typescript/ast";
import { isContentMappedSource, type MappedSource } from "../../project/compiler.ts";
import { sourceLocation } from "../syntax/typescript-ast.ts";

export interface CompilerSite {
  file: string;
  line: number;
  column: number;
  compilerSpan?: ReadonlyTextRange & { anchor: number };
}

export function nodeSpan(source: SourceFile, node: Node) {
  return { pos: node.getStart(source), end: node.end };
}

/** Verify the syntax that gives an operand its meaning, independently of its reported location. */
export function hasOriginalSyntax(mapping: MappedSource, node: Node, end = node.end, feature = SpanMapFeature.References) {
  const pos = node.getStart(mapping.source);
  return originalSpan(mapping, { pos, end }, feature)?.fidelity === SpanMapFidelity.Exact;
}

// Keep the full syntax span until compiler-side ownership and declaration comparisons
// have finished. The first character alone cannot distinguish a call from its callee.
export function compilerLocation(
  source: SourceFile, node: Node, { syntax = node, end = syntax.end }: { syntax?: Node; end?: number } = {},
) {
  const location = sourceLocation(source, node);
  if (!isContentMappedSource(source)) return location;
  // The location of an import is its specifier, but its syntax includes the import keyword.
  const pos = syntax.getStart(source);
  const anchor = node === syntax ? 0 : node.getStart(source) - pos;
  return { ...location, compilerSpan: { pos, end, anchor } };
}

/** Multiple adjacent copies are precise only when every character has the same displacement. */
function contiguousCopy({ spans }: MappedSource, { pos, end }: ReadonlyTextRange, original: number) {
  if (!spans) return false;
  const delta = original - pos;
  let next = pos;
  for (const segment of spans.segments) {
    if (segment.virtualEnd <= next) continue;
    if (segment.virtualStart > next || segment.kind !== SpanMapKind.Verbatim
      || segment.originalStart - segment.virtualStart !== delta) return false;
    next = segment.virtualEnd;
    if (next >= end) return true;
  }
  return false;
}

export function originalSpan(mapping: MappedSource, span: ReadonlyTextRange, feature: SpanMapFeature) {
  const { spans, source } = mapping;
  if (!spans || span.pos < 0 || span.end <= span.pos || span.end > source.text.length) return;
  const { range, fidelity } = spans.virtualToOriginalSpanForFeature(span, feature);
  if (range.pos < 0 || range.end <= range.pos || range.end > source.originalText.length) return;
  if (fidelity === SpanMapFidelity.Exact) return { range, fidelity };
  if (fidelity === SpanMapFidelity.Approximate && contiguousCopy(mapping, span, range.pos)) {
    return { range, fidelity: SpanMapFidelity.Exact };
  }
  if (fidelity === SpanMapFidelity.Atom) {
    // The compiler also returns Atom for a *partial* hit inside a synthetic wrapper.
    const whole = spans.originalToVirtualSpans(range, feature).some(copy =>
      copy.fidelity === SpanMapFidelity.Atom && copy.range.pos === span.pos && copy.range.end === span.end);
    if (whole) return { range, fidelity };
  }
}

export function originalReference(mapping: MappedSource, { compilerSpan }: CompilerSite) {
  return compilerSpan && originalSpan(mapping, compilerSpan, SpanMapFeature.References);
}

export function originalSite<T extends CompilerSite>(mapping: MappedSource, site: T, offset: number) {
  const { compilerSpan, ...details } = site;
  return { ...details, file: mapping.file, ...mapping.originalLocation(offset + (compilerSpan?.anchor ?? 0)) };
}
