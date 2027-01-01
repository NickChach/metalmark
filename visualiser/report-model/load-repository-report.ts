import type { DashboardComparisonReport, DashboardProjectReport } from "../../src/reporting";
import type { Comparison, ComparisonReport, ProjectReport, ReportDependent, RepositoryReport } from "./report";
import { sampleComparison, sampleProject } from "./sample-report";

interface DashboardResponses {
	"/api/project": DashboardProjectReport | { sample: true };
	"/api/comparison": DashboardComparisonReport;
}

export interface Dashboard {
	project: ProjectReport;
	comparison: Promise<Comparison>;
	sample: boolean;
}

async function readReport<Path extends keyof DashboardResponses>(
	resource: Path,
	signal: AbortSignal,
): Promise<DashboardResponses[Path]> {
	const response = await fetch(resource, { signal, cache: "no-store" });
	if (!response.ok) throw new Error(`Metalmark analysis failed (${response.status})`);
	return response.json();
}

export async function loadDashboard(signal: AbortSignal): Promise<Dashboard> {
	const project = process.env.NODE_ENV === "development" ? undefined : await readReport("/api/project", signal);
	if (!project || "sample" in project) {
		return { project: sampleProject, comparison: Promise.resolve(sampleComparison), sample: true };
	}
	return { project, comparison: loadComparison(signal), sample: false };
}

async function loadComparison(signal: AbortSignal): Promise<Comparison> {
	try {
		const report = await readReport("/api/comparison", signal);
		if ("unavailable" in report) return report;
		return { diagnostics: report.diagnostics, report: workspaceReport(report) };
	} catch {
		return { unavailable: "Git comparison failed. See the server output for details." };
	}
}

const statusLabels = { added: "A", modified: "M", deleted: "D" };

function workspaceReport(report: ComparisonReport): RepositoryReport {
	const diffs = new Map(report.files.map(({ path, diff }) => [path, diff]));
	return {
		repository: report.repository,
		comparison: `${report.comparison.base} → Working tree`,
		symbols: report.symbols,
		changes: report.changes.map(({ id, file, line, baselineLine, status, dependents, edges, cycles }) => ({
			change: { path: file, status: statusLabels[status], symbolId: id, line, baselineLine, diff: diffs.get(file) ?? [] },
			dependents: dependents.map(({ id, distance, baseline, head }): ReportDependent => {
				if (baseline && (!head || baseline.distance < head.distance)) {
					return { id, distance, path: baseline.path, baseline: true };
				}
				return { id, distance, path: head?.path ?? [] };
			}),
			edges,
			cycles,
		})),
	};
}
