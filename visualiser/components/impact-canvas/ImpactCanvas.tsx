import "@xyflow/react/base.css";

import { ReactFlow } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";
import { dependencyKey } from "../../../src/graph/dependency-graph";
import type { DependencyEdge } from "../../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../../src/graph/dependency-reachability";
import { DependencyArrow } from "../dependency-arrow/DependencyArrow";
import type { DependencyWire } from "../dependency-arrow/DependencyArrow";
import { SymbolButton } from "../symbol-button/SymbolButton";
import type { SymbolNode } from "../symbol-button/SymbolButton";
import { layoutImpactSymbols, minimumCanvasWidth } from "../../report-model/impact-graph-layout";
import type { ImpactRows } from "../../report-model/impact-graph-layout";
import { edgesForHop } from "../../report-model/report";
import styles from "./impact-canvas.module.css";

interface ImpactCanvasProps {
	rows: ImpactRows;
	edges: readonly DependencyEdge[];
	selectedId: string;
	path: readonly ImpactPathEdge[];
	minHeight: number;
	visible: boolean;
	onSelect: (id: string) => void;
}

const nodeTypes = { symbol: SymbolButton };
const edgeTypes = { dependency: DependencyArrow };

export function ImpactCanvas({ rows, edges, selectedId, path, minHeight, visible, onSelect }: ImpactCanvasProps) {
	const minWidth = minimumCanvasWidth(rows);
	const viewport = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState<{ width: number; height: number }>();

	useEffect(() => {
		const element = viewport.current;
		if (visible && element) element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
	}, [visible, minWidth]);

	useEffect(() => {
		const element = canvas.current;
		if (!element) return;

		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (width > 0 && height > 0) setSize({ width, height });
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const traceNodes = new Set([selectedId, ...path.map(({ to }) => to)]);
	const traceEdges = new Set(path.flatMap(edgesForHop).map(dependencyKey));
	const graphEdges = edges.map((edge): DependencyWire => {
		const id = dependencyKey(edge);
		const inPath = traceEdges.has(id);
		return {
			id,
			source: edge.from,
			target: edge.to,
			type: "dependency",
			data: { inPath },
			zIndex: inPath ? 1 : 0,
		};
	});
	const graphNodes =
		size &&
		layoutImpactSymbols(rows, size).map(
			({ symbol, ...geometry }): SymbolNode => ({
				...geometry,
				id: symbol.id,
				type: "symbol",
				data: {
					name: symbol.name,
					distance: symbol.distance,
					inPath: traceNodes.has(symbol.id),
					selected: symbol.id === selectedId,
					onSelect,
				},
			}),
		);

	return (
		<div className={styles.viewport} style={{ minHeight }} ref={viewport}>
			<div
				className={styles.canvas}
				style={{ minWidth }}
				ref={canvas}
				role="group"
				aria-label="Dependency graph. Select a symbol to inspect its dependency path."
			>
				{visible && graphNodes && (
					<ReactFlow
						nodes={graphNodes}
						edges={graphEdges}
						nodeTypes={nodeTypes}
						edgeTypes={edgeTypes}
						nodesDraggable={false}
						nodesConnectable={false}
						nodesFocusable={false}
						edgesFocusable={false}
						elementsSelectable={false}
						disableKeyboardA11y
						panOnDrag={false}
						panActivationKeyCode={null}
						zoomOnScroll={false}
						zoomOnDoubleClick={false}
						zoomOnPinch={false}
						preventScrolling={false}
						proOptions={{ hideAttribution: true }}
					/>
				)}
			</div>
		</div>
	);
}
