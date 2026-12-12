"use client";

import { useId, useMemo, useState } from "react";
import { impactView, indexChanges } from "../../report-model/impact-view";
import type { ChangeSelection } from "../../report-model/navigation";
import { ChangedFiles } from "../changed-files/ChangedFiles";
import { DependencyCycles } from "../dependency-cycles/DependencyCycles";
import { DependencyPath } from "../dependency-path/DependencyPath";
import { GitDiff } from "../git-diff/GitDiff";
import { ImpactGraph } from "../impact-graph/ImpactGraph";
import { ReportViewSwitcher } from "../report-view-switcher/ReportViewSwitcher";
import type { RepositoryReport, VisualiserReport } from "../../report-model/report";
import styles from "./visualiser-workspace.module.css";

type SelectionProps =
	| { selection: ChangeSelection; onNavigate: (selection: ChangeSelection) => void }
	| { selection?: never; onNavigate?: never };

type VisualiserWorkspaceProps = SelectionProps & {
	report: VisualiserReport | RepositoryReport;
	onExplore?: (id: string) => void;
	canExplore?: (id: string) => boolean;
};

export function VisualiserWorkspace({ report, selection, onNavigate, onExplore, canExplore }: VisualiserWorkspaceProps) {
	const index = useMemo(() => indexChanges(report), [report]);
	const { files, symbolName } = index;
	const workspaceId = useId();
	const impactPanelId = `${workspaceId}-impact-graph`;
	const diffPanelId = `${workspaceId}-git-diff`;
	const [local, setLocal] = useState<ChangeSelection>({ view: "impact-graph" });
	const navigate = onNavigate ?? setLocal;
	const model = impactView(index, selection ?? local);
	if (!model) return null;
	const { current, change, changedName, selectedId, graph, cycles, description, steps, baseline } = model;
	const { view } = current;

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
					graph={graph}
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

			<DependencyPath
				symbolName={symbolName(selectedId)}
				description={description}
				steps={steps}
				baseline={baseline}
				onExplore={canExplore?.(selectedId) && onExplore ? () => onExplore(selectedId) : undefined}
			/>
		</div>
	);
}
