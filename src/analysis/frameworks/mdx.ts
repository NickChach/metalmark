import { dirname } from "node:path";
import { additionalMapperDiagnostics, type TypeScriptProjectContext } from "../../project/compiler.ts";
import type { ProjectDiagnostic } from "../../project.ts";
import type { originalGraphInputs } from "../graph/graph-inputs.ts";
import { collectMdxDocuments } from "../mdx/mdx-documents.ts";
import { collectMdxSemanticDiagnostics } from "../mdx/mdx-diagnostics.ts";
import { remapMdxGraph } from "../mdx/mdx-graph.ts";

export interface MdxOptions {
  includeMdxSemanticDiagnostics?: boolean;
}

/** Collect against the augmented compiler view, then restore MDX identities on detached inputs. */
export function collectWithMdx(
  context: TypeScriptProjectContext, { includeMdxSemanticDiagnostics = false }: MdxOptions,
  collectInputs: (view: TypeScriptProjectContext) => ReturnType<typeof originalGraphInputs>,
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
    return collectInputs(view);
  };
  const inputs = projections.length
    ? context.withAdditionalSources(projections.map(({ projectedPath, text }) => [projectedPath, text]), collect)
    : collect(context);
  diagnostics.push(...semantic, ...inputs.diagnostics);
  // Even an unparseable document contributes a file node and can be an import target.
  const graph = documents.nodes.length ? remapMdxGraph(inputs, documents, dirname(context.configPath)) : inputs;
  return {
    graph, diagnostics,
    metadata: semantic.length ? { mdxSemanticDiagnostics: semantic } : {},
  };
}

export function hasMdxInput(nodes: readonly { kind: string; file?: string }[]) {
  return nodes.some(node => node.kind === "file" && node.file?.endsWith(".mdx"));
}
