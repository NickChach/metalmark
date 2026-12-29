import type { DependencyEdge } from "../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../src/graph/dependency-reachability";
import type { GitDiffReport } from "../../src/analysis/git/git-diff";
import type { GitDiffLine } from "../../src/analysis/git/diff-lines";
import type { GraphReport } from "../../src/analysis/graph/typescript-graph";

export interface ReportSymbol {
	id: string;
	name: string;
}

export interface ChangedFile {
	path: string;
	status: string;
	symbolId: string;
	line: number;
	baselineLine?: number;
	diffSummary?: string;
	diff: readonly DiffLine[];
}

export type DiffLine = GitDiffLine;

export interface ReportDependent {
	id: string;
	distance: number;
	path: readonly ImpactPathEdge[];
	baseline?: boolean;
}

export function edgesForHop(hop: ImpactPathEdge): readonly DependencyEdge[] {
	return [hop, ...(hop.parallelEdges ?? [])];
}

export interface ImpactView {
	change: ChangedFile;
	dependents: readonly ReportDependent[];
	edges: readonly DependencyEdge[];
	cycles?: GitDiffReport["changes"][number]["cycles"];
}

export interface RepositoryReport {
	repository: string;
	comparison: string;
	symbols: readonly ReportSymbol[];
	changes: readonly ImpactView[];
}

export interface ProjectNode extends ReportSymbol {
	kind: string;
	file?: string;
	line?: number;
	column?: number;
	inferredType?: string;
}

export type CallSite = Extract<NonNullable<GraphReport["unresolved"]>[number], { kind: "CALLS" }>;

export interface ProjectReport {
	callImplementations?: GraphReport["callImplementations"];
	unresolvedCalls?: readonly CallSite[];
	name: string;
	nodes: readonly ProjectNode[];
	edges: readonly DependencyEdge[];
	diagnostics: NonNullable<GraphReport["diagnostics"]>;
}

export type Comparison =
	| { report: RepositoryReport; diagnostics: GitDiffReport["diagnostics"] }
	| { unavailable: string };
