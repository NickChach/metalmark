import { useMemo } from "react";
import type { GraphSelection } from "../../report-model/navigation";
import { neighbourhood, type Direction, type ProjectIndex } from "../../report-model/project-graph";
import { projectRows, projectSelection } from "../../report-model/project-view";
import { DependencyPath } from "../dependency-path/DependencyPath";
import { ImpactCanvas } from "../impact-canvas/ImpactCanvas";
import styles from "./project-graph.module.css";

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
	const graph = useMemo(() => neighbourhood(index, focus, direction, depth), [index, focus, direction, depth]);
	const { levels, edges } = graph;
	const rows = useMemo(() => projectRows(index, levels, status), [index, levels, status]);
	const { root, selected, focused, path, steps, description, related } = useMemo(
		() => projectSelection(index, graph, focus, selection.selected),
		[index, graph, focus, selection.selected],
	);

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
					visible
					onSelect={id => onNavigate({ ...selection, selected: id })}
				/>
				<footer>Arrows point toward the dependency</footer>
			</section>
			<DependencyPath
				symbolName={selected.name}
				description={description}
				steps={steps}
				onExplore={focused ? undefined : () => onFocus(selected.id)}
			>
				{selected.file && <p>{selected.file}{selected.line && ":" + selected.line}</p>}
				{selected.inferredType && <p><code>{selected.inferredType}</code></p>}
				{status.has(selected.id) && <button type="button" onClick={() => onChange(selected.id)}>View Git diff</button>}
				{focused && (
					<div className={styles.related}>
						{levels.size === 1 && <p>No other nodes in this direction.</p>}
						{related.map(({ node, label }) => (
							<button type="button" key={node.id} onClick={() => onNavigate({ ...selection, selected: node.id })}>
								{node.name}
								<small>{label}{node.line && " · " + node.file + ":" + node.line}</small>
							</button>
						))}
					</div>
				)}
			</DependencyPath>
		</>
	);
}
