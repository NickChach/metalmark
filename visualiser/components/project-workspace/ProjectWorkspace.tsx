"use client";

import { useEffect, useMemo, useState } from "react";
import { indexProject } from "../../report-model/project-graph";
import type { Comparison, ProjectReport } from "../../report-model/report";
import { AnalysisDiagnostics } from "../analysis-diagnostics/AnalysisDiagnostics";
import { CallExplorer } from "../call-explorer/CallExplorer";
import { ProjectCycles } from "../project-cycles/ProjectCycles";
import { ProjectGraph } from "../project-graph/ProjectGraph";
import { ProjectTree } from "../project-tree/ProjectTree";
import { VisualiserWorkspace } from "../visualiser-workspace/VisualiserWorkspace";
import { useProjectNavigation } from "./useProjectNavigation";
import styles from "./project-workspace.module.css";

interface ProjectWorkspaceProps {
	project: ProjectReport;
	comparison: Promise<Comparison>;
}

export function ProjectWorkspace({ project, comparison }: ProjectWorkspaceProps) {
	const index = useMemo(() => indexProject(project), [project]);
	const [git, setGit] = useState<Comparison>();
	useEffect(() => {
		let live = true;
		comparison.then(result => { if (live) setGit(result); });
		return () => { live = false; };
	}, [comparison]);
	const report = git && "report" in git ? git.report : undefined;
	const diagnostics = git && "diagnostics" in git ? git.diagnostics : { baseline: [], head: project.diagnostics };
	const status = useMemo(() => new Map(report?.changes.map(({ change }) => [change.symbolId, change.status])), [report]);
	const { current, query, canGoBack, canGoForward, explore, canExplore, dispatch } = useProjectNavigation(index, report);
	const { graph, view, change } = current;
	const focus = index.byId.get(graph.focus);
	const views = [
		{ id: "Explorer", label: "Explorer" },
		{ id: "Changes", label: report ? `Changes (${report.changes.length})` : "Changes" },
		{ id: "Calls", label: "Calls" },
		{ id: "Cycles", label: `Cycles (${index.cycles.length})` },
	] as const;

	return (
		<>
			<AnalysisDiagnostics diagnostics={diagnostics} />
			<nav className={styles.nav} aria-label="Project navigation">
				<div>
					<button type="button" disabled={!canGoBack} onClick={() => dispatch({ type: "back" })}>← Back</button>
					<button type="button" disabled={!canGoForward} onClick={() => dispatch({ type: "forward" })}>Forward →</button>
				</div>
				<div>
					{views.map(({ id, label }) => (
						<button
							key={id}
							type="button"
							aria-pressed={view === id}
							disabled={id === "Changes" && !report}
							onClick={() => dispatch({ type: "view", view: id })}
						>
							{label}
						</button>
					))}
				</div>
				<span role="status">{!git ? "Checking Git…" : "unavailable" in git ? git.unavailable : git.report.comparison}</span>
			</nav>

			{view === "Explorer" && (focus ? (
				<div className={styles.explorer}>
					<ProjectTree
						nodes={index.ordered}
						focus={focus}
						status={status}
						query={query}
						onQuery={query => dispatch({ type: "search", query })}
						onFocus={explore}
					/>
					<ProjectGraph
						index={index}
						selection={graph}
						status={status}
						onNavigate={selection => dispatch({ type: "graph", selection })}
						onFocus={explore}
						onChange={id => dispatch({ type: "diff", id })}
					/>
				</div>
			) : <p className={styles.message}>No source files found in this project.</p>)}

			{view === "Changes" && report && (report.changes.length ? (
				<VisualiserWorkspace
					report={report}
					selection={change}
					onNavigate={selection => dispatch({ type: "change", selection })}
					onExplore={explore}
					canExplore={canExplore}
				/>
			) : <p className={styles.message}>No changed declarations in this project.</p>)}

			{view === "Calls" && (
				<CallExplorer
					project={project}
					selection={current.calls}
					onSelect={selection => dispatch({ type: "calls", selection })}
					onExplore={explore}
					canExplore={canExplore}
				/>
			)}

			{view === "Cycles" && <ProjectCycles index={index} status={status} onFocus={explore} />}
		</>
	);
}
