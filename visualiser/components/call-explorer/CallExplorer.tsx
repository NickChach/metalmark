import { useMemo } from "react";
import { callRange, destinations, filterCalls, indexCalls, reasons, type CallSelection } from "../../report-model/call-view";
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
	const { filters, position } = selection;
	const { locations, counts, controls } = useMemo(() => indexCalls(project), [project]);
	const sites = project.unresolvedCalls;
	const matches = useMemo(() => filterCalls(sites ?? [], filters), [sites, filters]);
	const start = position - position % pageSize;
	const selected = matches[position];
	const owner = selected?.from;

	if (!sites) return <p className={styles.calls}>Call evidence is unavailable in this report.</p>;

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

			<h3>Calls without a local edge ({sites.length})</h3>
			<p>Destination counts cover these calls only. Filter by reason to isolate unsupported scopes.</p>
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
								onSelect({ filters: next, position: 0 });
							}}
						>
							<option value="">All</option>
							{options.map(([value, name]) => <option key={value} value={`=${value}`}>{name}</option>)}
						</select>
					</label>
				))}
				<button type="button" disabled={!Object.keys(filters).length} onClick={() => onSelect({ filters: {}, position: 0 })}>
					Clear filters
				</button>
			</div>
			<div className={styles.results}>
				<div>
					<div className={styles.pagination}>
						<span role="status">
							{matches.length ? `${start + 1}–${Math.min(start + pageSize, matches.length)} of ${matches.length}`
								: sites.length ? "No calls match these filters." : "No calls without a local edge."}
						</span>
						{matches.length > pageSize && (
							<>
								<button type="button" disabled={!start} onClick={() => onSelect({ filters, position: start - pageSize })}>
									Previous
								</button>
								<button type="button" disabled={start + pageSize >= matches.length} onClick={() => onSelect({ filters, position: start + pageSize })}>
									Next
								</button>
							</>
						)}
					</div>
					<ol start={start + 1}>
						{matches.slice(start, start + pageSize).map((site, offset) => (
							<li key={callRange(site)}>
								<button
									type="button"
									aria-pressed={site === selected}
									onClick={() => site !== selected && onSelect({ filters, position: start + offset })}
								>
									<code>{callRange(site)}</code>
									<span>{destinations[site.destination]}</span>
									<span>{reasons[site.reason]}</span>
								</button>
							</li>
						))}
					</ol>
				</div>
				{selected && (
					<CallEvidence site={selected} onExplore={owner && canExplore(owner) ? () => onExplore(owner) : undefined} />
				)}
			</div>
		</section>
	);
}
