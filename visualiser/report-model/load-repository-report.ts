import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { GitDiffReport } from "../../src/analysis/git/git-diff";
import type { ReportDependent, RepositoryReport } from "./report";

const run = promisify(execFile);
const statusLabels = { added: "A", modified: "M", deleted: "D" };

export async function loadRepositoryReport(project: string) {
	const cli = resolve("..", "dist", "cli.js");
	const { stdout } = await run(process.execPath, [cli, "diff", "--project", project], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	const report: GitDiffReport = JSON.parse(stdout);
	return { diagnostics: report.diagnostics, report: workspaceReport(report) };
}

function workspaceReport(report: GitDiffReport): RepositoryReport {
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
