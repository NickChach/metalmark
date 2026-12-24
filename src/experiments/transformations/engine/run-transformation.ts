import { collectTypeScriptGraph, dependencyGraphOptions } from "../../../analysis/graph/typescript-graph.ts";
import { graphChanges, graphDeltaReport, type DependencyEdge } from "../../../graph/dependency-graph.ts";
import { isContentMappedSource } from "../../../project/content-mappers/source-mappings.ts";
import type { ProjectInput } from "../../../project/project-input.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { createTypeScriptExperimentRunner } from "../../typescript-experiments.ts";
import { compareDiagnostics, locateDiagnostics, requireMapperCoverage } from "./diagnostic-delta.ts";
import { applySourceEdits, editedOffset, type SourceEdit } from "./source-edits.ts";

export type TransformationMode = "isolated" | "coordinated";

interface Transformation {
  edits: readonly SourceEdit[];
  validate?(context: TypeScriptProjectContext, offsetsForFile: (path: string) => (offset: number) => number): void;
}

export function runSourceTransformation(
  configFile: ProjectInput,
  plan: (context: TypeScriptProjectContext) => Transformation,
) {
  const { analyze, realpath } = createTypeScriptExperimentRunner(configFile);
  const graphOptions = { ...dependencyGraphOptions, includeMdxSemanticDiagnostics: true };
  const baseline = analyze(context => {
    if (context.project.program.getCompilerOptions().noCheck) {
      throw new Error("Experiments require semantic checking. Set compilerOptions.noCheck to false in the selected project.");
    }
    requireMapperCoverage(context.reportMetadata.diagnostics);
    const { edits, validate } = plan(context);
    if (edits.some(({ source }) => isContentMappedSource(source))) {
      throw new Error("Experiments cannot edit content-mapped sources.");
    }
    const files = applySourceEdits(edits, realpath);
    const graph = collectTypeScriptGraph(context, graphOptions);
    return {
      files,
      validate,
      diagnostics: locateDiagnostics(context, files, realpath, false, graph.diagnostics ?? []),
      graph,
    };
  });
  const files = new Map([...baseline.files.values()].map(({ path, content }) => [path, content]));
  return analyze(context => {
    requireMapperCoverage(context.reportMetadata.diagnostics);
    baseline.validate?.(context, path => {
      const ranges = baseline.files.get(realpath(path))?.ranges ?? [];
      return offset => editedOffset(offset, ranges);
    });
    const graph = collectTypeScriptGraph(context, graphOptions);
    const modified = locateDiagnostics(context, baseline.files, realpath, true, graph.diagnostics ?? []);
    const changes = graphChanges(baseline.graph, graph);
    const affectedMdxReferences = removedMdxReferences(changes.removedEdges);
    return {
      configPath: context.configPath,
      ...compareDiagnostics(baseline.diagnostics, modified),
      graphDelta: graphDeltaReport(changes),
      ...(affectedMdxReferences.length > 0 && { affectedMdxReferences }),
    };
  }, { files });
}

function removedMdxReferences(edges: readonly DependencyEdge[]) {
  return edges.flatMap(({ from, to, kind, evidence }) => {
    const sites = evidence.filter(({ file }) => file.endsWith(".mdx"));
    return sites.length ? [{ from, to, kind, evidence: sites }] : [];
  });
}
