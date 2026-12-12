import type { ImpactGraphData } from "../../report-model/impact-view";
import { ImpactCanvas } from "../impact-canvas/ImpactCanvas";
import styles from "./impact-graph.module.css";

interface ImpactGraphProps {
	id: string;
	graph: ImpactGraphData;
	hidden: boolean;
	onSelect: (id: string) => void;
}

export function ImpactGraph({ id, graph, hidden, onSelect }: ImpactGraphProps) {
	const titleId = `${id}-title`;
	const { changedName, rows, edges, selectedId, path, directCount, indirectCount, hasCycles } = graph;

	return (
		<section id={id} className={styles.graph} aria-labelledby={titleId} hidden={hidden}>
			<header className={styles.heading}>
				<h2 id={titleId}>Impact of {changedName}</h2>
				<p>
					{directCount} direct {directCount === 1 ? "dependent" : "dependents"} / {indirectCount} transitive{" "}
					{indirectCount === 1 ? "dependent" : "dependents"}
				</p>
			</header>

			<ImpactCanvas
				rows={rows}
				edges={edges}
				selectedId={selectedId}
				path={path}
				visible={!hidden}
				onSelect={onSelect}
			/>

			<footer className={styles.footer}>
				<span>Arrows point toward the dependency</span>
				{hasCycles === false && <span>No cycles in this view</span>}
			</footer>
		</section>
	);
}
