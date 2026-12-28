import { dirname } from "node:path";
import { buildDependencyGraph } from "../../graph/dependency-graph.ts";
import { additionalMapperDiagnostics } from "../../project/content-mappers/mapper-diagnostics.ts";
import { sourceMappings } from "../../project/content-mappers/source-mappings.ts";
import type { ProjectInput } from "../../project/project-input.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../project/typescript-project-diagnostics.ts";
import { collectMdxDocuments } from "../mdx/mdx-documents.ts";
import { collectMdxSemanticDiagnostics } from "../mdx/mdx-diagnostics.ts";
import { remapMdxGraph } from "../mdx/mdx-graph.ts";
import { orderedUnresolved } from "./unresolved.ts";
import { collectGraphInputs, originalGraphInputs, type GraphOptions } from "./graph-inputs.ts";

// Omit report details while retaining the inferred types needed for dependency edges.
export const dependencyGraphOptions = {
  includeParameterSignatures: false,
  includeInferredTypes: false,
} as const satisfies GraphOptions;

type CollectionOptions = GraphOptions & { includeMdxSemanticDiagnostics?: boolean };
type CollectedGraph = ReturnType<typeof assembleGraph>;

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(
  context: TypeScriptProjectContext, options: CollectionOptions & { includeDeclarationTexts: true },
): CollectedGraph & Required<Pick<CollectedGraph, "declarationTexts">>;
export function collectTypeScriptGraph(context: TypeScriptProjectContext, options?: CollectionOptions): CollectedGraph;
export function collectTypeScriptGraph(context: TypeScriptProjectContext, options: CollectionOptions = {}) {
  const graph = assembleGraph(context, options);
  if (options.includeDeclarationTexts && !graph.declarationTexts) {
    throw new Error("Graph analysis did not return the requested declaration texts.");
  }
  return graph;
}

function assembleGraph(
  context: TypeScriptProjectContext,
  { includeMdxSemanticDiagnostics = false, ...options }: CollectionOptions,
) {
  const documents = collectMdxDocuments(context);
  const { projections, diagnostics } = documents;
  let semantic: ProjectDiagnostic[] = [];
  const collect = (view: TypeScriptProjectContext) => {
    if (view !== context) {
      diagnostics.push(...additionalMapperDiagnostics(context, view));
    }
    if (includeMdxSemanticDiagnostics && projections.length) {
      semantic = collectMdxSemanticDiagnostics(view.project.program, projections);
    }
    return originalGraphInputs(view, collectGraphInputs(view, options));
  };
  const inputs = projections.length
    ? context.withAdditionalSources(projections.map(({ projectedPath, text }) => [projectedPath, text]), collect)
    : collect(context);
  diagnostics.push(...semantic, ...inputs.diagnostics);
  // Even an unparseable document contributes a file node and can be an import target.
  const { symbols, moduleNodes, relationships, parameterSignatures, declarationTexts, unresolved, callImplementations } = documents.nodes.length
    ? remapMdxGraph(inputs, documents, dirname(context.configPath))
    : inputs;
  // Collectors can share module nodes. Duplicate declaration IDs must still fail graph validation.
  const modules = new Map(moduleNodes.map(node => [node.id, node]));
  return {
    configPath: context.configPath,
    ...buildDependencyGraph([...symbols, ...modules.values()], relationships),
    ...(unresolved && { unresolved: orderedUnresolved(unresolved), callImplementations }),
    ...(parameterSignatures && { parameterSignatures }),
    ...(declarationTexts && { declarationTexts }),
    ...(diagnostics.length > 0 && { diagnostics }),
    ...(semantic.length && { mdxSemanticDiagnostics: semantic }),
  };
}

export function buildTypeScriptGraph(
  configFile: ProjectInput,
  { includeDiagnostics = false, ...options }: GraphOptions & { includeDiagnostics?: boolean } = {},
) {
  return withTypeScriptProject(configFile, context =>
    withGraphMetadata(context, collectTypeScriptGraph(context, options), includeDiagnostics),
  { inputPolicy: "allow-empty" });
}

function withGraphMetadata(context: TypeScriptProjectContext, collected: CollectedGraph, includeDiagnostics: boolean) {
  const graph = { ...collected, sourceFiles: sourceMappings(context).files };
  if (!includeDiagnostics && context.sourceFiles.length) return graph;
  const diagnostics = mergeGraphDiagnostics(graph, context.reportMetadata.diagnostics,
    context.sourceFiles.length ? "partial" : "require-inputs");
  return includeDiagnostics && diagnostics.length ? { ...graph, diagnostics } : graph;
}

/** Project a live analysis onto the ordinary graph command's JSON fields. */
export function graphReportFromContext(context: TypeScriptProjectContext, graph: CollectedGraph) {
  const { configPath, sourceFiles, nodes, edges, parameterSignatures, unresolved, callImplementations, diagnostics, mdxSemanticDiagnostics } =
    withGraphMetadata(context, graph, true);
  // Only experiment deltas check MDX expressions. Preserve ordinary document and mapping diagnostics.
  const excluded = mdxSemanticDiagnostics && new Set(mdxSemanticDiagnostics);
  const reported = excluded ? diagnostics?.filter(item => !excluded.has(item)) : diagnostics;
  return {
    configPath, ...(reported?.length && { diagnostics: reported }), sourceFiles,
    nodes, edges, parameterSignatures, ...(unresolved && { unresolved, callImplementations }),
  };
}

export function graphReport(configFile: ProjectInput, includeUnresolved = false) {
  return withTypeScriptProject(configFile, context =>
    graphReportFromContext(context, collectTypeScriptGraph(context, { includeUnresolved })),
  { inputPolicy: "allow-empty" });
}

export type GraphReport = ReturnType<typeof graphReport>;

export function mergeGraphDiagnostics(
  graph: CollectedGraph, projectDiagnostics: readonly ProjectDiagnostic[] = [],
  policy: "require-inputs" | "partial" = "partial",
) {
  // Even an invalid MDX document is an input. An overlay or Git snapshot can lose its last input.
  const noInputs = projectDiagnostics.find(({ code }) => code === "TS18003");
  if (noInputs) {
    if (graph.nodes.some(node => node.kind === "file" && node.file.endsWith(".mdx"))) {
      projectDiagnostics = projectDiagnostics.filter(({ code }) => code !== noInputs.code);
    } else if (policy === "require-inputs") {
      throw new Error(`error ${noInputs.code}: ${noInputs.message}`);
    }
  }
  return [...projectDiagnostics, ...(graph.diagnostics ?? [])];
}
