"use client";

import { useEffect, useMemo, useState } from "react";
import { indexProject } from "../../report-model/project-graph";
import type { Comparison, ProjectReport } from "../../report-model/report";
import { AnalysisDiagnostics } from "../analysis-diagnostics/AnalysisDiagnostics";
import { ProjectCycles } from "../project-cycles/ProjectCycles";
import { ProjectGraph, type GraphSelection } from "../project-graph/ProjectGraph";
import { ProjectTree } from "../project-tree/ProjectTree";
import { VisualiserWorkspace, type ChangeSelection } from "../visualiser-workspace/VisualiserWorkspace";
import styles from "./project-workspace.module.css";

interface ProjectWorkspaceProps {
	project: ProjectReport;
	comparison: Promise<Comparison>;
}

interface Location {
	view: "Explorer" | "Changes" | "Cycles";
	graph: GraphSelection;
	change: ChangeSelection;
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
	const [query, setQuery] = useState("");
	const [history, setHistory] = useState<{ entries: Location[]; cursor: number }>(() => {
		const focus = index.initial?.id ?? "";
		return {
			entries: [{
				view: "Explorer",
				graph: { focus, selected: focus, depth: 1, direction: "Both" },
				change: { view: "impact-graph" },
			}],
			cursor: 0,
		};
	});
	const { cursor, entries } = history;
	const current = entries[cursor];
	const { graph, view, change } = current;
	const focus = index.byId.get(graph.focus);

	function navigate(update: Partial<Location>) {
		const next = { ...current, ...update };
		if (JSON.stringify(next) === JSON.stringify(current)) return;
		setHistory({ entries: [...entries.slice(0, cursor + 1), next], cursor: cursor + 1 });
	}

	function explore(id: string) {
		setQuery("");
		navigate({ view: "Explorer", graph: { ...graph, focus: id, selected: id } });
	}

	function showChanges() {
		const id = status.has(graph.selected) ? graph.selected : graph.focus;
		const target = view === "Explorer" && status.has(id) && change.changeId !== id
			? { changeId: id, view: "impact-graph" as const } : change;
		navigate({ view: "Changes", change: target });
	}

	function selectChange(next: ChangeSelection) {
		const id = next.symbolId ?? next.changeId;
		if (id && index.byId.has(id) && (next.changeId !== change.changeId || next.symbolId !== change.symbolId)) {
			setQuery("");
			navigate({ change: next, graph: { ...graph, focus: id, selected: id } });
		} else {
			navigate({ change: next });
		}
	}

	return (
		<>
			<AnalysisDiagnostics diagnostics={diagnostics} />
			<nav className={styles.nav} aria-label="Project navigation">
				<div>
					<button type="button" disabled={!cursor} onClick={() => setHistory({ entries, cursor: cursor - 1 })}>← Back</button>
					<button type="button" disabled={cursor >= entries.length - 1} onClick={() => setHistory({ entries, cursor: cursor + 1 })}>Forward →</button>
				</div>
				<div>
					<button type="button" aria-pressed={view === "Explorer"} onClick={() => navigate({ view: "Explorer" })}>Explorer</button>
					<button type="button" aria-pressed={view === "Changes"} onClick={showChanges} disabled={!report}>
						Changes{report ? " (" + report.changes.length + ")" : ""}
					</button>
					<button type="button" aria-pressed={view === "Cycles"} onClick={() => navigate({ view: "Cycles" })}>
						Cycles ({index.cycles.length})
					</button>
				</div>
				<span role="status">{!git ? "Checking Git…" : "unavailable" in git ? git.unavailable : git.report.comparison}</span>
			</nav>

			{view === "Explorer" && (focus ? (
				<div className={styles.explorer}>
					<ProjectTree nodes={index.ordered} focus={focus} status={status} query={query} onQuery={setQuery} onFocus={explore} />
					<ProjectGraph
						index={index}
						selection={graph}
						status={status}
						onNavigate={graph => navigate({ graph })}
						onFocus={explore}
						onChange={changeId => navigate({ view: "Changes", change: { changeId, view: "git-diff" } })}
					/>
				</div>
			) : <p className={styles.message}>No source files found in this project.</p>)}

			{view === "Changes" && report && (report.changes.length ? (
				<VisualiserWorkspace
					report={report}
					selection={change}
					onNavigate={selectChange}
					onExplore={explore}
					canExplore={id => index.byId.has(id)}
				/>
			) : <p className={styles.message}>No changed declarations in this project.</p>)}

			{view === "Cycles" && <ProjectCycles index={index} status={status} onFocus={explore} />}
		</>
	);
}
