import type { Edge, Node } from "@xyflow/react";
import { dependencyKey, type DependencyEdge } from "../../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../../src/graph/dependency-reachability";
import { layoutImpactSymbols, type CanvasSize, type ImpactRows, type ImpactSymbol } from "../../report-model/impact-graph-layout";
import { edgesForHop } from "../../report-model/report";

export type DependencyWire = Edge<{ inPath: boolean }, "dependency">;

export type SymbolNode = Node<Omit<ImpactSymbol, "id"> & {
	inPath: boolean;
	selected: boolean;
	onSelect: (id: string) => void;
}, "symbol">;

export interface CanvasGraph {
	rows: ImpactRows;
	edges: readonly DependencyEdge[];
	selectedId: string;
	path: readonly ImpactPathEdge[];
	onSelect: (id: string) => void;
}

export function flowGraph({ rows, edges, selectedId, path, onSelect }: CanvasGraph, size: CanvasSize) {
	const traceNodes = new Set([selectedId, ...path.flatMap(({ from, to }) => [from, to])]);
	const levels = new Map(Array.from(rows, ([level, nodes]) => nodes.map(node => [node.id, level] as const)).flat());
	const traceEdges = new Set(path.flatMap(edgesForHop).map(dependencyKey));
	const graphEdges = edges.map((edge): DependencyWire => {
		const id = dependencyKey(edge);
		const inPath = traceEdges.has(id);
		const sourceLevel = levels.get(edge.from)!;
		const targetLevel = levels.get(edge.to)!;
		return {
			id,
			source: edge.from,
			target: edge.to,
			sourceHandle: sourceLevel < targetLevel ? "bottom" : "top",
			targetHandle: sourceLevel > targetLevel ? "bottom" : "top",
			type: "dependency",
			data: { inPath },
			zIndex: inPath ? 1 : 0,
		};
	});
	const nodes = layoutImpactSymbols(rows, size).map(
		({ symbol: { id, ...symbol }, ...geometry }): SymbolNode => ({
			...geometry,
			id,
			type: "symbol",
			data: { ...symbol, inPath: traceNodes.has(id), selected: id === selectedId, onSelect },
		}),
	);
	return { nodes, edges: graphEdges };
}
