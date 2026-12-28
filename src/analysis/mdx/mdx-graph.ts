import { implementationSet } from "../relationships/calls/typescript-call-candidates.ts";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, getSymbolIdentity } from "../../graph/source-identity.ts";
import type { originalGraphInputs } from "../graph/graph-inputs.ts";
import type { collectMdxDocuments, MdxProjection } from "./mdx-documents.ts";

export function remapMdxGraph(
  { symbols, moduleNodes, relationships, parameterSignatures, declarationTexts, unresolved, callImplementations, relocateHandler }: ReturnType<typeof originalGraphInputs>,
  { projections, nodes }: ReturnType<typeof collectMdxDocuments>,
  directory: string,
) {
  const projectedFiles = new Map(projections.map(document => [document.projectedFile, document]));
  const documentsByDeclaration = new Map(nodes.map(node => [
    fileNode(node.file.replace(/\.mdx$/u, ".d.mdx.ts")).id, node.id,
  ]));
  const relocatedIds = new Map<string, string>();
  const remapSymbol = (symbol: typeof symbols[number]) => {
    const projection = projectedFiles.get(symbol.file);
    if (!projection) return [symbol];
    if (symbol.kind === "function" && symbol.name === projection.bodyName) {
      relocatedIds.set(symbol.id, fileNode(projection.file).id);
      return [];
    }
    const identity = getSymbolIdentity(directory, { ...symbol, file: projection.path });
    const location = projection.originalLocation(symbol.line, symbol.column);
    if (!location) throw new Error(`Could not locate MDX declaration ${symbol.name} in ${projection.file}`);
    relocatedIds.set(symbol.id, identity.id);
    return [{ ...symbol, ...identity, ...location }];
  };
  const graphSymbols = symbols.flatMap(remapSymbol);
  const relocatedModules = moduleNodes.map(node => {
    const projection = "file" in node ? projectedFiles.get(node.file) : undefined;
    let relocated = node;
    if (projection && node.kind === "file") relocated = fileNode(projection.file);
    if (projection && node.kind === "ipc-handler") {
      const site = relocateSite(projection, node);
      if (site) relocated = { ...site, id: relocateHandler(node.id, projection.file) };
    }
    if (relocated !== node) relocatedIds.set(node.id, relocated.id);
    return relocated;
  });
  const relocateId = (id: string) => relocatedIds.get(id) ?? id;
  const graphRelationships = relationships.flatMap<DependencyRelationship>(relationship => {
    const { evidence, from, to } = relationship;
    const projection = projectedFiles.get(evidence.file);
    const site = projection ? relocateSite(projection, evidence) : evidence;
    if (!site) return [];
    const edge = { ...relationship, from: relocateId(from), to: relocateId(to), evidence: site };
    const document = documentsByDeclaration.get(to);
    if (!document || site.import?.resolution !== "typescript" || site.import.kind === "type-only") return [edge];
    return [edge, {
      ...edge, to: document, evidence: { ...site, import: { ...site.import, resolution: "mdx-declaration" } },
    }];
  });
  const signatures = parameterSignatures?.flatMap(signature => {
    const projection = projectedFiles.get(signature.file);
    if (!projection) return [signature];
    const site = relocateSite(projection, signature);
    return site ? [{ ...site, ...(site.ownerIds && { ownerIds: site.ownerIds.map(relocateId) }) }] : [];
  });

  const texts = declarationTexts && new Map([...declarationTexts].flatMap(([id, text]) => {
    const relocated = relocateId(id);
    // The projected MDX body contributes file relationships, but has no corresponding declaration.
    return relocated.startsWith("file:") ? [] : [[relocated, text] as const];
  }));
  return {
    symbols: graphSymbols,
    callImplementations: callImplementations?.flatMap(record => {
      const document = projectedFiles.get(record.file);
      const site = document ? relocateSite(document, record) : record;
      if (!site) return [];
      if (document) {
        const last = document.originalLocation(record.endLine, record.endColumn - 1);
        if (!last) return [];
        site.endLine = last.line;
        site.endColumn = last.column + 1;
      }
      const issues = [...record.limitations ?? []];
      const candidates = record.candidates.flatMap(candidate => {
        const projection = projectedFiles.get(candidate.file);
        if (!projection) return [candidate];
        const mapped = relocateSite(projection, candidate);
        if (mapped && relocatedIds.has(candidate.id)) return [{ ...mapped, id: relocateId(candidate.id) }];
        issues.push("unmapped-implementation");
        return [];
      });
      return [{ ...site, from: site.from && relocateId(site.from), ...implementationSet(candidates, issues) }];
    }),
    unresolved: unresolved?.flatMap(record => {
      const projection = projectedFiles.get(record.file);
      if (!projection) return [record];
      const site = relocateSite(projection, record);
      if (!site) return [];
      if (site.kind === "CALLS") {
        const declaration = site.evidence?.declaration;
        const document = declaration && projectedFiles.get(declaration.file);
        if (document && declaration && site.evidence) {
          site.evidence = { ...site.evidence, declaration: relocateSite(document, declaration) };
        }
        const { signature, signatureCandidates } = site.evidence ?? {};
        if (site.evidence && (signature || signatureCandidates)) {
          site.evidence = { ...site.evidence };
          const relocate = (entry: NonNullable<typeof signature>) => {
            const document = entry.origin === "project-local" && projectedFiles.get(entry.file);
            return document ? relocateSite(document, entry) : entry;
          };
          if (signature) site.evidence.signature = relocate(signature);
          if (signatureCandidates) {
            const mapped = signatureCandidates.map(relocate);
            site.evidence.signatureCandidates = mapped.every(item => item !== undefined) ? mapped : undefined;
          }
        }
        // The exclusive end can be just past the copied MDX segment.
        const last = projection.originalLocation(site.endLine, site.endColumn - 1);
        if (!last) return [];
        site.endLine = last.line;
        site.endColumn = last.column + 1;
      }
      return [{ ...site, from: site.from && relocateId(site.from) }];
    }),
    moduleNodes: [...nodes, ...relocatedModules],
    relationships: graphRelationships,
    parameterSignatures: signatures,
    declarationTexts: texts,
  };
}

function relocateSite<T extends { file: string; line: number; column: number }>(projection: MdxProjection, site: T) {
  const location = projection.originalLocation(site.line, site.column);
  return location && { ...site, ...location, file: projection.file };
}
