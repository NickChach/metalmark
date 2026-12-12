"use client";

import { useId, useState } from "react";
import { pathSteps } from "../../report-model/path-steps";
import { ChangedFiles } from "../changed-files/ChangedFiles";
import { DependencyCycles } from "../dependency-cycles/DependencyCycles";
import { DependencyPath } from "../dependency-path/DependencyPath";
import { GitDiff } from "../git-diff/GitDiff";
import { ImpactGraph } from "../impact-graph/ImpactGraph";
import { ReportViewSwitcher } from "../report-view-switcher/ReportViewSwitcher";
import type { RepositoryReport, VisualiserReport } from "../../report-model/report";
import styles from "./visualiser-workspace.module.css";

export interface ChangeSelection {
	changeId?: string;
	symbolId?: string;
	view: "impact-graph" | "git-diff";
}

interface VisualiserWorkspaceProps {
	report: VisualiserReport | RepositoryReport;
	selection?: ChangeSelection;
	onNavigate?: (selection: ChangeSelection) => void;
	onExplore?: (id: string) => void;
	canExplore?: (id: string) => boolean;
}

export function VisualiserWorkspace({ report, selection, onNavigate, onExplore, canExplore }: VisualiserWorkspaceProps) {
	const changes = "changes" in report ? report.changes : [report];
	const workspaceId = useId();
	const impactPanelId = `${workspaceId}-impact-graph`;
	const diffPanelId = `${workspaceId}-git-diff`;
	const [local, setLocal] = useState<ChangeSelection>({ view: "impact-graph" });
	const current = selection ?? local;
	const navigate = onNavigate ?? setLocal;
	const { view, changeId, symbolId } = current;
	const active = changes.find(({ change }) => change.symbolId === changeId) ?? changes[0];
	if (!active) return null;

	const { change, dependents, edges, cycles } = active;
	const selected = dependents.find(({ id }) => id === symbolId);
	const selectedId = selected?.id ?? change.symbolId;

	const names = new Map(report.symbols.map(({ id, name }) => [id, name]));
	const symbolName = (id: string) => names.get(id) ?? id;
	const changedName = symbolName(change.symbolId);
	const changedSymbol = { id: change.symbolId, name: changedName, distance: 0 };
	const affectedSymbols = dependents.map(({ id, distance }) => ({ id, name: symbolName(id), distance }));
	const files = changes.map(({ change: { path, status, symbolId } }) => ({
		path, status, symbolId, symbolName: symbolName(symbolId),
	}));

	const steps = pathSteps(selected?.path ?? [], symbolName);
	steps.push({
		symbolId: change.symbolId,
		symbolName: changedName,
		evidence: [{
			description: "Changed declaration",
			locations: [{ file: change.path, line: selected?.baseline ? change.baselineLine ?? change.line : change.line }],
		}],
		changed: true,
	});

	function focusSymbol(id: string) {
		navigate({ changeId: id, view: "impact-graph" });
	}

	return (
		<div className={styles.workspace}>
			<ChangedFiles files={files} selectedId={view === "impact-graph" ? change.symbolId : undefined} onSelect={focusSymbol} />

			<div className={styles.content}>
				<ReportViewSwitcher
					views={[
						{ id: "impact-graph", label: "Impact graph", panelId: impactPanelId },
						{ id: "git-diff", label: "Git diff", panelId: diffPanelId },
					]}
					selectedView={view}
					onSelect={view => navigate({ ...current, view })}
				/>

				<ImpactGraph
					id={impactPanelId}
					hidden={view !== "impact-graph"}
					change={changedSymbol}
					dependents={affectedSymbols}
					edges={edges}
					selectedId={selectedId}
					path={selected?.path}
					hasCycles={cycles && cycles.length > 0}
					onSelect={symbolId => navigate({ ...current, symbolId })}
				/>

				{view === "impact-graph" && !!cycles?.length && <DependencyCycles cycles={cycles} symbolName={symbolName} />}

				<GitDiff
					id={diffPanelId}
					path={change.path}
					lines={change.diff}
					symbolName={changedName}
					description={change.diffSummary}
					hidden={view !== "git-diff"}
				/>
			</div>

			<DependencyPath symbolName={symbolName(selectedId)} distance={selected?.distance ?? 0} steps={steps} baseline={selected?.baseline}
				onExplore={canExplore?.(selectedId) && onExplore ? () => onExplore(selectedId) : undefined} />
		</div>
	);
}
