import { SpanMapFeature, SpanMapFidelity, type Node, type Statement } from "typescript/ast";
import { isBlock, isStatement, isVariableDeclaration } from "typescript/ast/is";
import type { MappedSource } from "../../project/content-mappers/source-mappings.ts";
import { walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { nodeSpan, originalSpan } from "./source-locations.ts";

/** Keep overloads in one lexical scope together. Supplemental copies of an
 * authored name share its ordinal even when the mapper wraps them differently. */
export function mappedDeclarationScopes() {
  const groups = new Map<string, { scopes: Map<Node, number>; sites: Map<string, number>; count: number }>();
  return (id: string, node: Node, location: { line: number; column: number }) => {
    let scope = node;
    while (scope.parent && !isBlock(scope)) scope = scope.parent;
    let group = groups.get(id);
    if (!group) {
      group = { scopes: new Map(), sites: new Map(), count: 0 };
      groups.set(id, group);
    }
    const site = location.line + ":" + location.column;
    const ordinal = group.sites.get(site) ?? group.scopes.get(scope) ?? ++group.count;
    group.scopes.set(scope, ordinal);
    group.sites.set(site, ordinal);
    return ordinal === 1 ? "" : "#" + ordinal;
  };
}

/** A generated function or IIFE can contain a document's top-level script.
 * Stop at authored scopes, even when their declaration feature is disabled. */
export function mappedStatements({ source, spans }: MappedSource) {
  if (!spans) return source.statements;
  const statements: Statement[] = [];
  walkTypeScriptNodes(source.statements, node => {
    if (!isStatement(node)) return;
    if (node.parent === source || node.parent && isBlock(node.parent)) statements.push(node);
    const pos = node.getStart(source);
    if (spans.virtualToOriginalSpan({ pos, end: pos + 1 }).fidelity === SpanMapFidelity.Exact) return [];
  });
  return statements;
}

// Fall back only when a known mapper lacks document symbols across the entire
// snapshot. A single segment can opt out without enabling the fallback.
export function declarationFeature(mapping: MappedSource) {
  return mapping.supportsDocumentSymbols === false ? SpanMapFeature.Definition : SpanMapFeature.DocumentSymbols;
}

export function declarationLocation(
  mapping: MappedSource, { node, nameNode }: { node: Node; nameNode: Node },
  generated: ReadonlySet<Node>,
) {
  // A copied property under a synthetic container cannot establish a qualified application name.
  for (let parent = node.parent; parent && !isBlock(parent); parent = parent.parent) {
    if (generated.has(parent)) return;
  }
  const { source } = mapping;
  const name = nodeSpan(source, nameNode);
  const start = isVariableDeclaration(node) ? node.parent.getStart(source) : node.getStart(source);
  // A reference copied into a generated "const" or "function" is not a declaration.
  const header = originalSpan(mapping, { pos: start, end: name.end }, declarationFeature(mapping));
  if (header?.fidelity === SpanMapFidelity.Exact) return mapping.originalLocation(header.range.pos + name.pos - start);
}
