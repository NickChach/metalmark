import "@xyflow/react/base.css";

import { ReactFlow } from "@xyflow/react";
import { minimumCanvasHeight, minimumCanvasWidth } from "../../report-model/impact-graph-layout";
import { DependencyArrow } from "../dependency-arrow/DependencyArrow";
import { SymbolButton } from "../symbol-button/SymbolButton";
import { flowGraph, type CanvasGraph } from "./flow-graph";
import { useCanvasViewport } from "./useCanvasViewport";
import styles from "./impact-canvas.module.css";

interface ImpactCanvasProps extends CanvasGraph {
	visible: boolean;
}

const nodeTypes = { symbol: SymbolButton };
const edgeTypes = { dependency: DependencyArrow };

export function ImpactCanvas({ visible, ...graph }: ImpactCanvasProps) {
	const minWidth = minimumCanvasWidth(graph.rows);
	const minHeight = minimumCanvasHeight(Math.max(0, ...graph.rows.keys()));
	const { viewport, canvas, size } = useCanvasViewport(visible, minWidth, graph.selectedId);

	return (
		<div className={styles.viewport} style={{ minHeight }} ref={viewport}>
			<div
				className={styles.canvas}
				style={{ minWidth }}
				ref={canvas}
				role="group"
				aria-label="Dependency graph. Select a symbol to inspect its dependency path."
			>
				{visible && size && (
					<ReactFlow
						{...flowGraph(graph, size)}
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
