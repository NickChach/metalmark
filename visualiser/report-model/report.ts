import type { DependencyEdge } from "../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../src/graph/dependency-reachability";
import type { DashboardComparisonReport, DashboardProjectReport } from "../../src/reporting";

export type ComparisonReport = Exclude<DashboardComparisonReport, { unavailable: string }>;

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

export type DiffLine = ComparisonReport["files"][number]["diff"][number];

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
	cycles?: ComparisonReport["changes"][number]["cycles"];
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

export type CallSite = DashboardProjectReport["unresolvedCalls"][number];

export interface ProjectReport {
	callImplementations?: DashboardProjectReport["callImplementations"];
	unresolvedCalls?: readonly CallSite[];
	name: string;
	nodes: readonly ProjectNode[];
	edges: readonly DependencyEdge[];
	diagnostics: DashboardProjectReport["diagnostics"];
}

export type Comparison =
	| { report: RepositoryReport; diagnostics: ComparisonReport["diagnostics"] }
	| Extract<DashboardComparisonReport, { unavailable: string }>;
