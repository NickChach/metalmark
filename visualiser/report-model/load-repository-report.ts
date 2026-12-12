import { execFile } from "node:child_process";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import type { GitDiffReport } from "../../src/analysis/git/git-diff";
import type { GraphReport } from "../../src/analysis/graph/typescript-graph";
import { fileNode } from "../../src/graph/source-identity";
import type { Comparison, ProjectReport, ReportDependent, RepositoryReport } from "./report";

const run = promisify(execFile);
const statusLabels = { added: "A", modified: "M", deleted: "D" };

interface CommandReports {
	graph: GraphReport;
	diff: GitDiffReport;
}

async function readReport<C extends keyof CommandReports>(command: C, project: string): Promise<CommandReports[C]> {
	const cli = resolve("..", "dist", "cli.js");
	const { stdout } = await run(process.execPath, [cli, command, "--project", project], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	return JSON.parse(stdout);
}

export async function loadProject(project: string): Promise<ProjectReport> {
	const { sourceFiles, nodes, edges, diagnostics = [] } = await readReport("graph", project);
	// A source with no imports or declarations can be absent from the dependency graph.
	const ids = new Set(nodes.map(node => node.id));
	const files = sourceFiles.map(fileNode).filter(node => !ids.has(node.id));
	return { name: basename(dirname(project)), nodes: [...nodes, ...files], edges, diagnostics };
}

export async function loadComparison(project: string): Promise<Comparison> {
	try {
		await run("git", ["rev-parse", "--verify", "HEAD"], { cwd: dirname(project) });
	} catch {
		return { unavailable: "Git changes require a repository with at least one commit." };
	}
	try {
		const report = await readReport("diff", project);
		return { diagnostics: report.diagnostics, report: workspaceReport(report) };
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		return { unavailable: "Git comparison failed. See the server output for details." };
	}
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
