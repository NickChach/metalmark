import { useMemo } from "react";
import { minimumCanvasHeight, type ImpactSymbol } from "../../report-model/impact-graph-layout";
import { neighbourhood, type Direction, type ProjectIndex } from "../../report-model/project-graph";
import { pathSteps } from "../../report-model/path-steps";
import { DependencyPath } from "../dependency-path/DependencyPath";
import { ImpactCanvas } from "../impact-canvas/ImpactCanvas";
import styles from "./project-graph.module.css";

export interface GraphSelection {
	focus: string;
	selected: string;
	direction: Direction;
	depth: number;
}

interface ProjectGraphProps {
	index: ProjectIndex;
	selection: GraphSelection;
	status: ReadonlyMap<string, string>;
	onNavigate: (selection: GraphSelection) => void;
	onFocus: (id: string) => void;
	onChange: (id: string) => void;
}

const directions: Direction[] = ["Dependencies", "Dependents", "Both"];

export function ProjectGraph({ index, selection, status, onNavigate, onFocus, onChange }: ProjectGraphProps) {
	const { focus, direction, depth } = selection;
	const { levels, edges, pathTo } = useMemo(() => neighbourhood(index, focus, direction, depth), [index, focus, direction, depth]);
	const root = index.byId.get(focus)!;
	const selected = index.byId.get(levels.has(selection.selected) ? selection.selected : focus)!;
	const level = levels.get(selected.id)!;
	const distance = Math.abs(level);
	const path = pathTo(selected.id);
	const steps = pathSteps(path, id => index.byId.get(id)!.name);
	const end = level < 0 ? selected : root;
	if (distance) steps.push({
		symbolId: end.id,
		symbolName: end.name,
		evidence: [{
			description: end.kind,
			locations: end.file && end.line ? [{ file: end.file, line: end.line, column: end.column }] : [],
		}],
	});
	const rows = useMemo(() => {
		const groups = new Map<number, ImpactSymbol[]>();
		let top = 0;
		for (const value of levels.values()) top = Math.min(value, top);
		for (const [id, value] of levels) {
			const node = index.byId.get(id)!;
			const row = value - top;
			const label = value === 0 ? "Focus" : value < 0 ? "Dependency" : "Dependent";
			if (!groups.has(row)) groups.set(row, []);
			groups.get(row)!.push({
				id, name: node.name, distance: Math.abs(value), label, status: status.get(id),
				title: node.file && node.line ? node.name + " · " + node.file + ":" + node.line : node.name,
			});
		}
		return groups;
	}, [index, levels, status]);
	const relation = level < 0 ? "dependency" : "dependent";
	const description = !distance ? "Focused " + selected.kind
		: distance === 1 ? "Direct " + relation + " / 1 hop" : "Transitive " + relation + " / " + distance + " hops";

	return (
		<>
			<section className={styles.graph} aria-label="Project graph">
				<div className={styles.controls}>
					<div role="group" aria-label="Direction">
						{directions.map(option => (
							<button type="button" key={option} aria-pressed={option === direction}
								onClick={() => onNavigate({ ...selection, direction: option, selected: focus })}>
								{option}
							</button>
						))}
					</div>
					<label>
						Depth
						<select value={depth} onChange={event => onNavigate({ ...selection, depth: Number(event.target.value), selected: focus })}>
							{[1, 2, 3, 4, 5, 0].map(value => <option key={value} value={value}>{value || "All"}</option>)}
						</select>
					</label>
				</div>
				<header>
					<h2>{root.name}</h2>
					<p>{root.file ?? root.kind}{root.line && ":" + root.line}</p>
					<p>{levels.size} {levels.size === 1 ? "node" : "nodes"} · {edges.length} {edges.length === 1 ? "relationship" : "relationships"}</p>
				</header>
				<ImpactCanvas
					key={focus}
					rows={rows}
					edges={edges}
					selectedId={selected.id}
					path={path}
					minHeight={minimumCanvasHeight(Math.max(...rows.keys()))}
					visible
					onSelect={id => onNavigate({ ...selection, selected: id })}
				/>
				<footer>Arrows point toward the dependency</footer>
			</section>
			<DependencyPath
				symbolName={selected.name}
				distance={distance}
				description={description}
				steps={steps}
				onExplore={distance ? () => onFocus(selected.id) : undefined}
			>
				{selected.file && <p>{selected.file}{selected.line && ":" + selected.line}</p>}
				{selected.inferredType && <p><code>{selected.inferredType}</code></p>}
				{status.has(selected.id) && <button type="button" onClick={() => onChange(selected.id)}>View Git diff</button>}
				{!distance && (
					<div className={styles.related}>
						{levels.size === 1 && <p>No other nodes in this direction.</p>}
						{Array.from(levels, ([id, level]) => {
							if (Math.abs(level) !== 1) return null;
							const node = index.byId.get(id)!;
							return (
								<button type="button" key={id} onClick={() => onNavigate({ ...selection, selected: id })}>
									{node.name}
									<small>{level < 0 ? "Dependency" : "Dependent"}{node.line && " · " + node.file + ":" + node.line}</small>
								</button>
							);
						})}
					</div>
				)}
			</DependencyPath>
		</>
	);
}
