import { buildDependencyGraph } from "../../graph.ts";
import { sourceMappings, withTypeScriptProject, type TypeScriptProjectContext } from "../../project/compiler.ts";
import type { ProjectInput, ProjectDiagnostic } from "../../project.ts";
import { collectWithMdx, hasMdxInput, type MdxOptions } from "../frameworks/mdx.ts";
import { orderedUnresolved } from "./unresolved.ts";
import { originalGraphInputs } from "../source-mapping/relationship-projection.ts";
import { collectGraphInputs, type GraphOptions } from "./graph-inputs.ts";

// Omit report details while retaining the inferred types needed for dependency edges.
export const dependencyGraphOptions = {
  includeParameterSignatures: false,
  includeInferredTypes: false,
} as const satisfies GraphOptions;

type CollectionOptions = GraphOptions & MdxOptions;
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

function assembleGraph(context: TypeScriptProjectContext, options: CollectionOptions) {
  const { graph, diagnostics, metadata } = collectWithMdx(context, options, view =>
    originalGraphInputs(view, collectGraphInputs(view, options)));
  const { symbols, moduleNodes, relationships, parameterSignatures, declarationTexts, unresolved, callImplementations } = graph;
  // Collectors can share module nodes. Duplicate declaration IDs must still fail graph validation.
  const modules = new Map(moduleNodes.map(node => [node.id, node]));
  return {
    configPath: context.configPath,
    ...buildDependencyGraph([...symbols, ...modules.values()], relationships),
    ...(unresolved && { unresolved: orderedUnresolved(unresolved), callImplementations }),
    ...(parameterSignatures && { parameterSignatures }),
    ...(declarationTexts && { declarationTexts }),
    ...(diagnostics.length > 0 && { diagnostics }),
    ...metadata,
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

export function withGraphMetadata(context: TypeScriptProjectContext, collected: CollectedGraph, includeDiagnostics: boolean) {
  const graph = { ...collected, sourceFiles: sourceMappings(context).files };
  if (!includeDiagnostics && context.sourceFiles.length) return graph;
  const diagnostics = mergeGraphDiagnostics(graph, context.reportMetadata.diagnostics,
    context.sourceFiles.length ? "partial" : "require-inputs");
  return includeDiagnostics && diagnostics.length ? { ...graph, diagnostics } : graph;
}

export function mergeGraphDiagnostics(
  graph: CollectedGraph, projectDiagnostics: readonly ProjectDiagnostic[] = [],
  policy: "require-inputs" | "partial" = "partial",
) {
  // Even an invalid MDX document is an input. An overlay or Git snapshot can lose its last input.
  const noInputs = projectDiagnostics.find(({ code }) => code === "TS18003");
  if (noInputs) {
    if (hasMdxInput(graph.nodes)) {
      projectDiagnostics = projectDiagnostics.filter(({ code }) => code !== noInputs.code);
    } else if (policy === "require-inputs") {
      throw new Error(`error ${noInputs.code}: ${noInputs.message}`);
    }
  }
  return [...projectDiagnostics, ...(graph.diagnostics ?? [])];
}
