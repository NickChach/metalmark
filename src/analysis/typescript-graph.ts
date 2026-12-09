import { dirname } from "node:path";
import { buildDependencyGraph, type DependencyRelationship } from "../graph/dependency-graph.ts";
import { fileNode, getSymbolIdentity } from "../graph/source-identity.ts";
import { collectMdxDocuments, type MdxProjection } from "./mdx/mdx-documents.ts";
import { collectTypeScriptCalls } from "./relationships/calls/typescript-calls.ts";
import { indexTypeScriptDeclarations } from "./symbols/typescript-declaration-index.ts";
import { collectTypeScriptImports } from "./relationships/typescript-imports.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, isValueTypeDependencySource, type ReportedSymbol,
} from "./symbols/typescript-inferred-types.ts";
import { collectTypeScriptRenderRelationships } from "./relationships/typescript-jsx-dependencies.ts";
import { collectParameterSignatures } from "./symbols/typescript-parameters.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "../project/typescript-project.ts";
import { collectTypeScriptTests } from "./relationships/typescript-tests.ts";
import { collectTypeScriptTypeRelationships } from "./relationships/types/typescript-type-dependencies.ts";
import { collectTypeScriptValueRelationships } from "./relationships/values/typescript-value-dependencies.ts";

interface GraphOptions {
  includeParameterSignatures?: boolean;
  includeInferredTypes?: boolean;
}

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(
  context: TypeScriptProjectContext,
  options: GraphOptions = {},
) {
  const { projections, nodes, diagnostics } = collectMdxDocuments(context);
  const directory = dirname(context.configPath);
  const projectedFiles = new Map(projections.map(document => [document.projectedFile, document]));
  const collect = (view: TypeScriptProjectContext) => collectGraphInputs(view, options);
  const { symbols, moduleNodes, relationships, parameterSignatures } = projections.length
    ? context.withAdditionalSources(projections.map(({ projectedPath, text }) => [projectedPath, text]), collect)
    : collect(context);

  const documentsByDeclaration = new Map(nodes.map(node => [
    fileNode(node.file.replace(/\.mdx$/u, ".d.mdx.ts")).id, node.id,
  ]));
  const relocatedIds = new Map<string, string>();
  const remapSymbol = (symbol: ReportedSymbol) => {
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
    const projection = node.kind === "file" && projectedFiles.get(node.file);
    const relocated = projection ? fileNode(projection.file) : node;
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
    if (!document || !site.import || site.import.kind === "type-only" || !site.import.specifier.endsWith(".mdx")) return [edge];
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
  return {
    configPath: context.configPath,
    ...buildDependencyGraph([...graphSymbols, ...graphFiles.values()], graphRelationships),
    ...(signatures && { parameterSignatures: signatures }),
    ...(diagnostics.length > 0 && { diagnostics }),
  };
}

function relocateSite<T extends { file: string; line: number; column: number }>(projection: MdxProjection, site: T) {
  const location = projection.originalLocation(site.line, site.column);
  return location && { ...site, ...location, file: projection.file };
}

function collectGraphInputs(
  context: TypeScriptProjectContext,
  { includeParameterSignatures = true, includeInferredTypes = true }: GraphOptions,
) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const inferredTypes = collectInferredSymbolTypes(
    checker, index, includeInferredTypes ? undefined : isValueTypeDependencySource,
  );
  const symbols: readonly ReportedSymbol[] = includeInferredTypes
    ? formatInferredSymbolTypes(checker, index.symbols, inferredTypes)
    : index.symbols;
  const calls = collectTypeScriptCalls(checker, index);
  const imports = collectTypeScriptImports(context, index);
  const renderRelationships = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index, inferredTypes);
  const values = collectTypeScriptValueRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const moduleNodes = [...imports.nodes, ...tests.nodes, ...values.nodes];
  const relationships: DependencyRelationship[] = [
    ...calls, ...imports.relationships, ...renderRelationships, ...typeRelationships, ...values.relationships,
    ...tests.relationships,
  ];
  return {
    symbols, moduleNodes, relationships,
    parameterSignatures: includeParameterSignatures ? collectParameterSignatures(checker, index) : undefined,
  };
}

export function buildTypeScriptGraph(
  configFile: string,
  { includeDiagnostics = false, ...options }: GraphOptions & { includeDiagnostics?: boolean } = {},
) {
  return withTypeScriptProject(configFile, context => {
    const graph = collectTypeScriptGraph(context, options);
    const hasMdx = graph.nodes.some(node => node.kind === "file" && node.file.endsWith(".mdx"));
    if (!hasMdx && !context.sourceFiles.length) {
      const noInputs = context.reportMetadata.diagnostics?.find(({ code }) => code === "TS18003");
      if (noInputs) throw new Error(`error ${noInputs.code}: ${noInputs.message}`);
    }
    if (!includeDiagnostics) return graph;
    const diagnostics = [
      ...(context.reportMetadata.diagnostics ?? []).filter(({ code }) => code !== "TS18003" || !hasMdx),
      ...(graph.diagnostics ?? []),
    ];
    return { ...graph, ...(diagnostics.length > 0 && { diagnostics }) };
  }, undefined, undefined, true);
}
