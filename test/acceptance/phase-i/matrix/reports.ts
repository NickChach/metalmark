import { isDeepStrictEqual } from "node:util";
import type { GraphReport, MatrixProject, SymbolsReport } from "./project.ts";

export function readReports({ clean, check, fixture: { roots } }: MatrixProject) {
  const inspection = clean<{ sourceFiles: string[]; rootFiles: string[]; configFiles: string[] }>("inspect");
  check("ingestion.configured-files", isDeepStrictEqual(inspection.rootFiles, [...roots].sort()), "configured roots");
  check("ingestion.configured-files", isDeepStrictEqual(inspection.sourceFiles, [...roots, "barrel.ts", "model.ts"].sort()), "local source files");
  check("ingestion.configured-files", isDeepStrictEqual(inspection.configFiles, ["base.json", "tsconfig.json"]), "inherited configuration");
  const symbols = clean<SymbolsReport>("symbols");
  const graph = clean<GraphReport>("graph");
  const nodeIds = new Set(graph.nodes.map(n => n.id));
  check("reports.graph-integrity", nodeIds.size === graph.nodes.length && symbols.symbols.every(s => nodeIds.has(s.id)), "unique graph nodes and symbol inclusion");
  const { parameterSignatures } = symbols;
  check("reports.parameter-agreement", Array.isArray(parameterSignatures) && isDeepStrictEqual(parameterSignatures, graph.parameterSignatures),
    "consistent parameter signatures");
  check("reports.graph-integrity", graph.edges.every(e => nodeIds.has(e.from) && nodeIds.has(e.to)), "all edge endpoints exist");
  return { symbols, graph, nodeIds };
}
