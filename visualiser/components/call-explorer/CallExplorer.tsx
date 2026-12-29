import { useMemo } from "react";
import { callControls, callLabels, callRange, destinations, filterCalls, indexCalls, siteKey, views, type CallSelection } from "../../report-model/call-view";
import type { ProjectReport } from "../../report-model/report";
import { CallEvidence } from "../call-evidence/CallEvidence";
import styles from "./call-explorer.module.css";

interface CallExplorerProps {
	project: ProjectReport;
	selection: CallSelection;
	onSelect: (selection: CallSelection) => void;
	canExplore: (id: string) => boolean;
	onExplore: (id: string) => void;
}

const pageSize = 15;

export function CallExplorer({ project, selection, onSelect, canExplore, onExplore }: CallExplorerProps) {
	const { view = "unresolved", filters, position } = selection;
	const { locations, counts, groups, bySite } = useMemo(() => indexCalls(project), [project]);
	const sites = groups[view];
	const controls = useMemo(() => callControls(sites, view), [sites, view]);
	const matches = useMemo(() => filterCalls(sites, filters), [sites, filters]);
	const start = position - position % pageSize;
	const selected = matches[position];
	const owner = selected?.from;

	if (!project.unresolvedCalls && !groups.implementations.length && !groups.aliases.length) return <p className={styles.calls}>Call evidence is unavailable in this report.</p>;

	return (
		<section className={styles.calls} aria-label="Call coverage">
			<h2>Call coverage</h2>
			<p>Current project · Resolved locations count distinct source starts. Calls sharing a start count once.</p>
			<dl className={styles.summary}>
				<div>
					<dt>Resolved locations</dt>
					<dd>{locations}</dd>
				</div>
				{Object.entries(destinations).map(([key, label]) => (
					<div key={key}>
						<dt>{label}</dt>
						<dd>{counts[key as keyof typeof counts]}</dd>
					</div>
				))}
			</dl>

			<div className={styles.views} role="group" aria-label="Call evidence views">
				{(Object.keys(views) as (keyof typeof views)[]).map(key => (
					<button key={key} type="button" aria-pressed={key === view}
						onClick={() => key !== view && onSelect({ view: key, filters: {}, position: 0 })}>
						{views[key]} ({groups[key].length})
					</button>
				))}
			</div>
			<p>{view === "unresolved" ? "Destination counts cover calls without a local edge. Filter by reason to isolate unsupported scopes."
				: view === "implementations" ? "Traced implementations include calls through local bindings. Candidates add no dependency edges."
				: "These calls retain a local edge to the alias. The destination describes the underlying global constructor."}</p>
			<div className={styles.filters}>
				{controls.map(({ key, label, options }) => (
					<label key={key}>
						{label}
						<select
							value={filters[key] === undefined ? "" : `=${filters[key]}`}
							onChange={event => {
								const next = { ...filters };
								const value = event.target.value;
								if (value) next[key] = value.slice(1);
								else delete next[key];
								onSelect({ view, filters: next, position: 0 });
							}}
						>
							<option value="">All</option>
							{options.map(([value, name]) => <option key={value} value={`=${value}`}>{name}</option>)}
						</select>
					</label>
				))}
				<button type="button" disabled={!Object.keys(filters).length} onClick={() => onSelect({ view, filters: {}, position: 0 })}>
					Clear filters
				</button>
			</div>
			<div className={styles.results}>
				<div>
					<div className={styles.pagination}>
						<span role="status">
							{matches.length ? `${start + 1}–${Math.min(start + pageSize, matches.length)} of ${matches.length}`
								: sites.length ? "No calls match these filters." : `No ${views[view].toLowerCase()}.`}
						</span>
						{matches.length > pageSize && (
							<>
								<button type="button" disabled={!start} onClick={() => onSelect({ view, filters, position: start - pageSize })}>
									Previous
								</button>
								<button type="button" disabled={start + pageSize >= matches.length} onClick={() => onSelect({ view, filters, position: start + pageSize })}>
									Next
								</button>
							</>
						)}
					</div>
					<ol start={start + 1}>
						{matches.slice(start, start + pageSize).map((site, offset) => (
							<li key={siteKey(site)}>
								<button
									type="button"
									aria-pressed={site === selected}
									onClick={() => site !== selected && onSelect({ view, filters, position: start + offset })}
								>
									<code>{callRange(site)}</code>
									{callLabels(site).map((label, index) => <span key={index}>{label}</span>)}
								</button>
							</li>
						))}
					</ol>
				</div>
				{selected && (
					<CallEvidence key={siteKey(selected)} site={selected} implementation={bySite.get(siteKey(selected))} onExplore={owner && canExplore(owner) ? () => onExplore(owner) : undefined} />
				)}
			</div>
		</section>
	);
}
