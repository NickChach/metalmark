import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, getSymbolIdentity } from "../../graph/source-identity.ts";
import type { collectGraphInputs } from "../graph/graph-inputs.ts";
import type { collectMdxDocuments, MdxProjection } from "./mdx-documents.ts";

export function remapMdxGraph(
  { symbols, moduleNodes, relationships, parameterSignatures, declarationTexts, relocateHandler }: ReturnType<typeof collectGraphInputs>,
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
  const graphFiles = new Map<string, typeof moduleNodes[number]>(nodes.map(node => [node.id, node]));
  for (const node of moduleNodes) {
    const projection = "file" in node ? projectedFiles.get(node.file) : undefined;
    let relocated = node;
    if (projection && node.kind === "file") relocated = fileNode(projection.file);
    if (projection && node.kind === "ipc-handler") {
      const site = relocateSite(projection, node);
      if (site) relocated = { ...site, id: relocateHandler(node.id, projection.file) };
    }
    if (relocated !== node) relocatedIds.set(node.id, relocated.id);
    graphFiles.set(relocated.id, relocated);
  }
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
    nodes: [...graphSymbols, ...graphFiles.values()],
    relationships: graphRelationships,
    parameterSignatures: signatures,
    declarationTexts: texts,
  };
}

function relocateSite<T extends { file: string; line: number; column: number }>(projection: MdxProjection, site: T) {
  const location = projection.originalLocation(site.line, site.column);
  return location && { ...site, ...location, file: projection.file };
}
