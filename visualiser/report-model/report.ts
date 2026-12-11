import type { DependencyEdge } from "../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../src/graph/dependency-reachability";

export interface ReportSymbol {
	id: string;
	name: string;
}

export interface ChangedFile {
	path: string;
	status: string;
	symbolId: string;
	line: number;
	diffSummary?: string;
	diff: readonly DiffLine[];
}

export interface DiffLine {
	kind: "context" | "addition" | "deletion";
	line: number;
	text: string;
}

export interface ReportDependent {
	id: string;
	distance: number;
	path: readonly ImpactPathEdge[];
}

export function edgesForHop(hop: ImpactPathEdge): readonly DependencyEdge[] {
	return [hop, ...(hop.parallelEdges ?? [])];
}

export interface VisualiserReport {
	repository: string;
	comparison: string;
	change: ChangedFile;
	symbols: readonly ReportSymbol[];
	dependents: readonly ReportDependent[];
	edges: readonly DependencyEdge[];
}
