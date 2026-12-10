import "@xyflow/react/base.css";

import { BaseEdge, Handle, Position, ReactFlow } from "@xyflow/react";
import type { Edge, EdgeProps, Node, NodeProps } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";
import { dependencyKey } from "../../../../src/graph/dependency-graph";
import type { DependencyEdge } from "../../../../src/graph/dependency-graph";
import type { ReportDependent, ReportSymbol } from "../report";
import styles from "./impact-graph.module.css";

type SymbolNode = Node<{
	name: string;
	distance: number;
	inPath: boolean;
	selected: boolean;
	onSelect: (id: string) => void;
}, "symbol">;

type DependencyWire = Edge<{ inPath: boolean }, "dependency">;

interface ImpactGraphProps {
	change: ReportSymbol;
	dependents: readonly ReportDependent[];
	edges: readonly DependencyEdge[];
	names: ReadonlyMap<string, string>;
	selectedId: string;
	path: readonly DependencyEdge[] | undefined;
	hidden: boolean;
	onSelect: (id: string) => void;
}

const nodeHeight = 55;
const rowPadding = 24;
const minimumRowSpacing = 112;
const maximumRowSpacing = 142;

function SymbolButton({ id, data }: NodeProps<SymbolNode>) {
	const { name, distance, inPath, selected, onSelect } = data;
	const label = distance === 0 ? "Changed" : distance === 1 ? "Direct" : "Transitive";

	return (
		<>
			<Handle type="source" position={Position.Top} className={styles.handle} />
			<button
				className={styles.node}
				type="button"
				data-changed={distance === 0}
				data-in-path={inPath}
				aria-pressed={selected}
				onClick={() => onSelect(id)}
			>
				<strong>{name}</strong>
				<span>{label}</span>
			</button>
			<Handle type="target" position={Position.Bottom} className={styles.handle} />
		</>
	);
}

function DependencyArrow({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<DependencyWire>) {
	const tipY = targetY + 5;
	const bendY = (sourceY + tipY) / 2;
	const line = `M ${sourceX} ${sourceY} V ${bendY} H ${targetX} V ${tipY}`;
	const arrow = `M ${targetX - 4} ${tipY + 5} L ${targetX} ${tipY} L ${targetX + 4} ${tipY + 5}`;

	return (
		<BaseEdge
			id={id}
			path={`${line} ${arrow}`}
			interactionWidth={0}
			className={data?.inPath ? styles.trace : styles.wire}
		/>
	);
}

const nodeTypes = { symbol: SymbolButton };
const edgeTypes = { dependency: DependencyArrow };

export function ImpactGraph({
	change, dependents, edges, names, selectedId, path, hidden, onSelect,
}: ImpactGraphProps) {
	const canvas = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState<{ width: number; height: number }>();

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

	const rows = Map.groupBy([{ id: change.id, distance: 0 }, ...dependents], ({ distance }) => distance);
	const distances = new Map([[change.id, 0], ...dependents.map(({ id, distance }) => [id, distance] as const)]);
	const directCount = rows.get(1)?.length ?? 0;
	const indirectCount = dependents.length - directCount;
	const maxDistance = Math.max(...rows.keys());
	const columns = Math.max(...Array.from(rows.values(), (row) => row.length));

	// An edge back to a smaller distance cannot participate in a cycle if all edges do the same.
	const acyclic = edges.every(({ from, to }) => (distances.get(from) ?? 0) > (distances.get(to) ?? 0));

	const traceNodes = new Set([selectedId, ...(path ?? []).map(({ to }) => to)]);
	const traceEdges = new Set(path?.map(dependencyKey));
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

	const graphNodes: SymbolNode[] = [];
	if (size) {
		const paddedWidth = Math.min(size.width - 24, 710);
		const columnWidth = paddedWidth / columns;
		const nodeWidth = Math.min(columnWidth - 8, 190);
		const rowSpacing = Math.min((size.height - nodeHeight) / (maxDistance + 1), maximumRowSpacing);
		const top = (size.height - nodeHeight - maxDistance * rowSpacing) / 2;

		for (const [distance, row] of rows) {
			row.forEach(({ id }, index) => {
				const column = row.length === 1
					? (columns - 1) / 2
					: index * (columns - 1) / (row.length - 1);
				const columnCenter = (size.width - paddedWidth) / 2 + (column + 0.5) * columnWidth;
				graphNodes.push({
					id,
					type: "symbol",
					position: { x: columnCenter - nodeWidth / 2, y: top + distance * rowSpacing },
					width: nodeWidth,
					height: nodeHeight,
					data: {
						name: names.get(id) ?? id,
						distance,
						inPath: traceNodes.has(id),
						selected: id === selectedId,
						onSelect,
					},
				});
			});
		}
	}

	return (
		<section
			id="impact-graph"
			className={styles.graph}
			aria-labelledby="impact-title"
			hidden={hidden}
		>
			<header className={styles.heading}>
				<h2 id="impact-title">Impact of {change.name}</h2>
				<p>
					{directCount} direct {directCount === 1 ? "dependent" : "dependents"} /{" "}
					{indirectCount} transitive {indirectCount === 1 ? "dependent" : "dependents"}
				</p>
			</header>

			<div
				className={styles.canvas}
				style={{ minHeight: 2 * rowPadding + nodeHeight + maxDistance * minimumRowSpacing }}
				ref={canvas}
				role="group"
				aria-label="Call graph. Select a symbol to inspect its dependency path."
			>
				{!hidden && size && (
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

			<footer className={styles.footer}>
				<span>Arrows point to the callee</span>
				{acyclic && <span>No cycles in this view</span>}
			</footer>
		</section>
	);
}
