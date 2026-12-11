import type { DependencyEdge } from "../../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../../src/graph/dependency-reachability";
import { ImpactCanvas } from "../impact-canvas/ImpactCanvas";
import { minimumCanvasHeight } from "../../report-model/impact-graph-layout";
import type { ImpactSymbol } from "../../report-model/impact-graph-layout";
import styles from "./impact-graph.module.css";

interface ImpactGraphProps {
	id: string;
	change: ImpactSymbol;
	dependents: readonly ImpactSymbol[];
	edges: readonly DependencyEdge[];
	selectedId: string;
	path?: readonly ImpactPathEdge[];
	hidden: boolean;
	onSelect: (id: string) => void;
}

export function ImpactGraph({ id, change, dependents, edges, selectedId, path = [], hidden, onSelect }: ImpactGraphProps) {
	const titleId = `${id}-title`;
	const symbols = [change, ...dependents];
	const rows = Map.groupBy(symbols, ({ distance }) => distance);
	const distances = new Map(symbols.map(({ id, distance }) => [id, distance]));
	const directCount = rows.get(1)?.length ?? 0;
	const indirectCount = dependents.length - directCount;

	// Strictly decreasing distances along every edge prove this view has no cycles.
	const acyclic = edges.every(({ from, to }) => (distances.get(from) ?? 0) > (distances.get(to) ?? 0));

	return (
		<section id={id} className={styles.graph} aria-labelledby={titleId} hidden={hidden}>
			<header className={styles.heading}>
				<h2 id={titleId}>Impact of {change.name}</h2>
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
				minHeight={minimumCanvasHeight(Math.max(...rows.keys()))}
				visible={!hidden}
				onSelect={onSelect}
			/>

			<footer className={styles.footer}>
				<span>Arrows point to the callee</span>
				{acyclic && <span>No cycles in this view</span>}
			</footer>
		</section>
	);
}
