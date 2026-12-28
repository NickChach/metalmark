import { implementationSet, type CallImplementation } from "../relationships/calls/typescript-call-candidates.ts";
import { SpanMapFeature, SpanMapFidelity, type ReadonlyTextRange } from "typescript/ast";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";
import type { MappedSource, SourceMappings } from "../../project/content-mappers/source-mappings.ts";
import type { CompilerRelationship } from "../relationships/file-relationships.ts";
import type { IpcNode } from "../relationships/electron-ipc.ts";
import type { PackageNode } from "../relationships/imports/typescript-imports.ts";
import type { MappedDeclarations } from "./mapped-declarations.ts";
import { originalSite, originalSpan, type CompilerSite } from "./source-locations.ts";

export type ModuleNode = FileNode | PackageNode | IpcNode;

export interface RelationshipInputs {
  relationships: readonly CompilerRelationship[];
  moduleNodes: readonly ModuleNode[];
  relocateHandler(id: string, file: string, originalOffset?: number): string;
}

function reference(mapping: MappedSource, site: CompilerSite, invocation: boolean) {
  const span = site.compilerSpan;
  if (!span) return;
  const original = originalSpan(mapping, span, SpanMapFeature.References);
  if (invocation && (original?.fidelity !== SpanMapFidelity.Exact
    || !originalSpan(mapping, span, SpanMapFeature.CallHierarchy))) return;
  return original;
}

function siteKey({ file }: MappedSource, { pos, end }: ReadonlyTextRange) {
  return JSON.stringify([file, pos, end]);
}

// A mapper can copy an expression out of its declaration into a top-level
// type check. Prefer all verified declaration owners over that file fallback.
function originalEvidence() {
  const targets = new Map<string, string | undefined>();
  const owners = new Map<string, Map<string, number>>();
  const candidates: { edge: DependencyRelationship; atom?: string; fallback?: Map<string, number> }[] = [];

  function record(edge: DependencyRelationship, mapping?: MappedSource, original?: ReturnType<typeof originalSpan>) {
    if (!mapping) {
      candidates.push({ edge });
      return;
    }
    const { from, kind, to, evidence } = edge;
    let atom;
    if (original && (kind === "REFERENCES" || kind === "READS" || kind === "WRITES" || kind === "TYPE_DEPENDS_ON")) {
      // Check aliases against every projection of the token, including exact copies.
      const token = siteKey(mapping, original.range);
      if (!targets.has(token)) targets.set(token, to);
      else if (targets.get(token) !== to) targets.set(token, undefined);
      if (original.fidelity === SpanMapFidelity.Atom) atom = token;
    } else if (original?.fidelity === SpanMapFidelity.Atom) return;
    const key = JSON.stringify([kind, to, evidence]);
    let ids = owners.get(key);
    if (!ids) {
      ids = new Map();
      owners.set(key, ids);
    }
    const previous = ids.get(from);
    if (previous !== undefined) {
      // An exact copy stands on its own even if a matching alias was collected first.
      if (!atom) delete candidates[previous].atom;
      return;
    }
    ids.set(from, candidates.length);
    const fallback = kind !== "IPC" && from === fileNode(mapping.file).id ? ids : undefined;
    candidates.push({ edge, atom, fallback });
  }

  function relationships() {
    return candidates.flatMap(({ edge, atom, fallback }) =>
      (atom && !targets.get(atom)) || (fallback && fallback.size > 1) ? [] : [edge]);
  }
  return { record, relationships };
}

export function mappedDependencies(
  input: RelationshipInputs,
  sources: SourceMappings, declarations: MappedDeclarations,
) {
  const { mapped } = sources;
  const { publicId, originals } = declarations;
  const modules = mappedModules(input.moduleNodes, input.relocateHandler, sources, declarations);
  const sites = originalEvidence();
  const resolvedCalls = new Set<string>();
  const primaryTargets = new Map<string, Set<string>>();
  const supplementalCalls: { key: string; edge: DependencyRelationship; mapping: MappedSource }[] = [];
  for (const edge of input.relationships) {
    const { evidence, kind } = edge;
    const mapping = mapped.get(evidence.file);
    const to = publicId(edge.to);
    if (!to) continue;
    const owner = publicId(edge.from);
    if (!mapping) {
      if (owner) sites.record(owner === edge.from && to === edge.to ? edge : { ...edge, from: owner, to });
      continue;
    }

    const invocation = kind === "CALLS" || kind === "TESTS";
    const inferred = edge.origin === "inferred";
    const original = inferred ? undefined : reference(mapping, evidence, invocation);
    let site;
    if (original) {
      const { range } = original;
      site = originalSite(mapping, evidence, range.pos);
    } else if (inferred) {
      // Inferred dependencies use the declaration itself as their anchor.
      const declaration = originals.get(edge.from);
      if (!declaration?.canInfer) continue;
      const { file, line, column } = declaration.symbol;
      site = { file, line, column };
    } else continue;

    // An authored invocation may be nested inside a compiler-generated setup wrapper.
    const from = owner ?? (invocation ? fileNode(mapping.file).id : undefined);
    if (!from) continue;
    const projected = { from, kind, to, evidence: site };
    if (kind === "CALLS" && original) {
      const key = siteKey(mapping, original.range);
      resolvedCalls.add(key);
      if (mapping.source.canonicalSourceFileName) {
        supplementalCalls.push({ key, mapping, edge: projected });
        continue;
      }
      const targets = primaryTargets.get(key) ?? new Set<string>();
      targets.add(to);
      primaryTargets.set(key, targets);
    }
    sites.record(projected, mapping, original);
  }
  // A supplemental copy can rebind the same syntax through a generated import.
  // Keep supplemental-only sites and matching copies regardless of traversal order.
  for (const { key, edge, mapping } of supplementalCalls) {
    const targets = primaryTargets.get(key);
    if (!targets || targets.has(edge.to)) sites.record(edge, mapping);
  }
  const relationships = sites.relationships();
  const endpoints = new Set(relationships.flatMap(edge => [edge.from, edge.to]));
  const moduleNodes = modules.filter(node => endpoints.has(node.id) || node.kind === "file" && mapped.has(node.file));
  function unresolvedCalls<T extends CompilerSite>(calls: readonly T[]) {
    return mappedUnresolvedCalls(calls, sources, resolvedCalls);
  }
  function implementations(calls: CallImplementation[]) {
    const records = new Map<string, CallImplementation>();
    const none = new Set<string>();
    for (const call of calls) {
      const [site] = mappedUnresolvedCalls([call], sources, none);
      if (!site) continue;
      const key = JSON.stringify([site.file, site.line, site.column, site.endLine, site.endColumn]);
      const previous = records.get(key);
      const issues = [...call.limitations ?? [], ...previous?.limitations ?? []];
      const candidates = call.candidates.flatMap(candidate => {
        const id = publicId(candidate.id);
        if (!id) {
          issues.push("unmapped-implementation");
          return [];
        }
        const original = originals.get(candidate.id)?.symbol;
        if (!original) return [candidate];
        const { file, line, column } = original;
        return [{ id, file, line, column }];
      });
      if (previous) candidates.push(...previous.candidates);
      records.set(key, { ...site, from: site.from && publicId(site.from), ...implementationSet(candidates, issues) });
    }
    return [...records.values()];
  }
  return { declarations, relationships, moduleNodes, unresolvedCalls, implementations };
}

function mappedUnresolvedCalls<T extends CompilerSite>(
  calls: readonly T[], { mapped }: SourceMappings, resolvedCalls: ReadonlySet<string>,
) {
  const seen = new Set<string>();
  return calls.flatMap(call => {
    const mapping = mapped.get(call.file);
    if (!mapping) return [call];
    const invocation = !("kind" in call && call.kind === "IMPORTS");
    const original = reference(mapping, call, invocation);
    if (original?.fidelity !== SpanMapFidelity.Exact) return [];
    const key = siteKey(mapping, original.range);
    if ((invocation && resolvedCalls.has(key)) || seen.has(key)) return [];
    seen.add(key);
    const projected = { ...call, ...originalSite(mapping, call, original.range.pos) };
    delete projected.compilerSpan;
    if (invocation && "endLine" in call) {
      const end = mapping.originalLocation(original.range.end);
      return [{ ...projected, endLine: end.line, endColumn: end.column }];
    }
    return [projected];
  });
}

function mappedModules(
  nodes: Iterable<ModuleNode>, relocateHandler: RelationshipInputs["relocateHandler"],
  { mapped }: SourceMappings, { relocated }: MappedDeclarations,
) {
  const result = new Map<string, ModuleNode>();
  const handlers: { node: Extract<ModuleNode, { kind: "ipc-handler" }>; mapping: MappedSource; pos: number }[] = [];
  for (const mapping of mapped.values()) {
    const node = fileNode(mapping.file);
    result.set(node.id, node);
  }
  for (const node of nodes) {
    const mapping = "file" in node && mapped.get(node.file);
    if (!mapping) {
      result.set(node.id, node);
    } else if (node.kind === "ipc-handler") {
      const original = reference(mapping, node, false);
      if (original?.fidelity !== SpanMapFidelity.Exact) {
        relocated.set(node.id, undefined);
        continue;
      }
      handlers.push({ node, mapping, pos: original.range.pos });
    }
  }
  for (const { node, mapping, pos } of handlers.sort((a, b) => a.pos - b.pos)) {
    const id = relocateHandler(node.id, mapping.file, pos);
    relocated.set(node.id, id);
    result.set(id, { ...originalSite(mapping, node, pos), id });
  }
  return [...result.values()];
}
