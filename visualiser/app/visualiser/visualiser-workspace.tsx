"use client";

import { useState } from "react";
import { ChangedFiles } from "./changed-files";
import { DependencyPath } from "./dependency-path";
import { ImpactGraph } from "./impact-graph/impact-graph";
import { GitDiff } from "./git-diff";
import type { VisualiserReport } from "./report";
import styles from "./visualiser-workspace.module.css";

const reportViews = [
	{ id: "impact-graph", label: "Impact graph" },
	{ id: "git-diff", label: "Git diff" },
] as const;

type ReportView = (typeof reportViews)[number]["id"];

interface VisualiserWorkspaceProps {
	report: VisualiserReport;
	initialSymbolId: string;
}

export function VisualiserWorkspace({ report, initialSymbolId }: VisualiserWorkspaceProps) {
	const { change, dependents, edges, symbols } = report;
	const [view, setView] = useState<ReportView>("impact-graph");
	const [selectedId, setSelectedId] = useState(initialSymbolId);
	const selected = dependents.find(({ id }) => id === selectedId);
	const names = new Map(symbols.map(({ id, name }) => [id, name]));
	const changedName = names.get(change.symbolId) ?? change.symbolId;

	function focusChange() {
		setSelectedId(change.symbolId);
		setView("impact-graph");
	}

	return (
		<div className={styles.workspace}>
			<ChangedFiles
				change={change}
				symbolName={changedName}
				selected={view === "impact-graph" && selectedId === change.symbolId}
				onSelect={focusChange}
			/>

			<div className={styles.content}>
				<div className={styles.views} role="group" aria-label="Report view">
					{reportViews.map(({ id, label }) => (
						<button
							key={id}
							className={styles.view}
							type="button"
							aria-pressed={id === view}
							aria-controls={id}
							onClick={() => setView(id)}
						>
							{label}
						</button>
					))}
				</div>

				<ImpactGraph
					hidden={view !== "impact-graph"}
					change={{ id: change.symbolId, name: changedName }}
					dependents={dependents}
					edges={edges}
					names={names}
					selectedId={selectedId}
					path={selected?.path}
					onSelect={setSelectedId}
				/>

				<GitDiff hidden={view !== "git-diff"} change={change} symbolName={changedName} />
			</div>

			<DependencyPath
				selectedId={selectedId}
				dependent={selected}
				change={change}
				names={names}
			/>
		</div>
	);
}
