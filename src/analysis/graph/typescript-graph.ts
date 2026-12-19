import { dirname } from "node:path";
import { buildDependencyGraph } from "../../graph/dependency-graph.ts";
import { relativeSourcePath } from "../../graph/source-identity.ts";
import { additionalMapperDiagnostics } from "../../project/content-mappers/mapper-diagnostics.ts";
import type { ProjectInput } from "../../project/project-input.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../project/typescript-project-diagnostics.ts";
import { collectMdxDocuments } from "../mdx/mdx-documents.ts";
import { collectMdxSemanticDiagnostics } from "../mdx/mdx-diagnostics.ts";
import { remapMdxGraph } from "../mdx/mdx-graph.ts";
import { collectGraphInputs, type GraphOptions } from "./graph-inputs.ts";

// Omit report details while retaining the inferred types needed for dependency edges.
export const dependencyGraphOptions = {
  includeParameterSignatures: false,
  includeInferredTypes: false,
} as const satisfies GraphOptions;

/** Analyze a live project and return a graph detached from the compiler snapshot. */
export function collectTypeScriptGraph(
  context: TypeScriptProjectContext,
  { includeMdxSemanticDiagnostics = false, ...options }: GraphOptions & { includeMdxSemanticDiagnostics?: boolean } = {},
) {
  const documents = collectMdxDocuments(context);
  const { projections, diagnostics } = documents;
  const collect = (view: TypeScriptProjectContext) => {
    if (view !== context) {
      for (const diagnostic of additionalMapperDiagnostics(view.project, dirname(context.configPath))) {
        const reported = context.reportMetadata.diagnostics?.some(d => d.code === diagnostic.code && d.file === diagnostic.file);
        if (!reported) diagnostics.push(diagnostic);
      }
    }
    if (includeMdxSemanticDiagnostics && projections.length) {
      diagnostics.push(...collectMdxSemanticDiagnostics(view.project.program, projections));
    }
    return collectGraphInputs(view, options);
  };
  const inputs = projections.length
    ? context.withAdditionalSources(projections.map(({ projectedPath, text }) => [projectedPath, text]), collect)
    : collect(context);
  // Even an unparseable document contributes a file node and can be an import target.
  const { symbols, moduleNodes, relationships, parameterSignatures, declarationTexts } = documents.nodes.length
    ? remapMdxGraph(inputs, documents, dirname(context.configPath))
    : inputs;
  // Collectors can share module nodes. Duplicate declaration IDs must still fail graph validation.
  const modules = new Map(moduleNodes.map(node => [node.id, node]));
  return {
    configPath: context.configPath,
    ...buildDependencyGraph([...symbols, ...modules.values()], relationships),
    ...(parameterSignatures && { parameterSignatures }),
    ...(declarationTexts && { declarationTexts }),
    ...(diagnostics.length > 0 && { diagnostics }),
  };
}

export function buildTypeScriptGraph(
  configFile: ProjectInput,
  { includeDiagnostics = false, ...options }: GraphOptions & { includeDiagnostics?: boolean } = {},
) {
  return withTypeScriptProject(configFile, context => {
    const directory = dirname(context.configPath);
    const graph = {
      ...collectTypeScriptGraph(context, options),
      sourceFiles: context.sourceFiles.map(path => relativeSourcePath(directory, path)).sort(),
    };
    const hasMdx = graph.nodes.some(node => node.kind === "file" && node.file.endsWith(".mdx"));
    if (!hasMdx && !context.sourceFiles.length) {
      const noInputs = context.reportMetadata.diagnostics?.find(({ code }) => code === "TS18003");
      if (noInputs) throw new Error(`error ${noInputs.code}: ${noInputs.message}`);
    }
    if (!includeDiagnostics) return graph;
    const diagnostics = mergeGraphDiagnostics(graph, context.reportMetadata.diagnostics);
    return { ...graph, ...(diagnostics.length > 0 && { diagnostics }) };
  }, { inputPolicy: "allow-empty" });
}

/** Project the graph onto the JSON fields exposed by the graph command. */
export function graphReport(configFile: ProjectInput) {
  const { configPath, diagnostics, sourceFiles, nodes, edges, parameterSignatures } =
    buildTypeScriptGraph(configFile, { includeDiagnostics: true });
  return { configPath, diagnostics, sourceFiles, nodes, edges, parameterSignatures };
}

export type GraphReport = ReturnType<typeof graphReport>;

export function mergeGraphDiagnostics(
  graph: ReturnType<typeof collectTypeScriptGraph>, projectDiagnostics: readonly ProjectDiagnostic[] = [],
) {
  const hasMdx = graph.nodes.some(node => node.kind === "file" && node.file.endsWith(".mdx"));
  return [
    ...projectDiagnostics.filter(({ code }) => code !== "TS18003" || !hasMdx),
    ...(graph.diagnostics ?? []),
  ];
}
