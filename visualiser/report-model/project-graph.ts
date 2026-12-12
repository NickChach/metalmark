import { findDependencyCycles } from "../../src/graph/dependency-cycles";
import type { DependencyEdge } from "../../src/graph/dependency-graph";
import { traceDependents, type ImpactPathEdge } from "../../src/graph/dependency-reachability";
import type { ProjectNode, ProjectReport } from "./report";

export type Direction = "Dependencies" | "Dependents" | "Both";

function reverse({ from, to, kind, evidence }: DependencyEdge): DependencyEdge {
	return { from: to, to: from, kind, evidence };
}

export function indexProject({ nodes, edges }: ProjectReport) {
	const byId = new Map(nodes.map(node => [node.id, node]));
	const outgoing = Map.groupBy(edges, edge => edge.from);
	const incoming = Map.groupBy(edges, edge => edge.to);
	const cycles = findDependencyCycles({ nodes, edges, incoming, outgoing });
	const reversed = Map.groupBy(edges.map(reverse), edge => edge.to);
	const ordered = [...nodes].sort((a, b) =>
		(a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0) || a.name.localeCompare(b.name));
	const declarations = ordered.filter(node => node.file && node.kind !== "file");
	const initial = declarations.find(node => incoming.has(node.id) || outgoing.has(node.id))
		?? declarations[0] ?? ordered.find(node => node.file) ?? ordered[0];
	return { byId, ordered, incoming, outgoing, reversed, cycles, initial };
}

export type ProjectIndex = ReturnType<typeof indexProject>;

export function neighbourhood(index: ProjectIndex, root: string, direction: Direction, depth: number) {
	const limit = depth || undefined;
	const dependents = traceDependents(index, [root], direction === "Dependencies" ? 0 : limit, undefined, true);
	const dependencies = traceDependents({ incoming: index.reversed }, [root], direction === "Dependents" ? 0 : limit, undefined, true);
	// Put dependencies above the focus and dependents below. Cycles can reach a node in both directions.
	const levels = new Map([[root, 0]]);
	for (const { id, distance } of dependents.values()) levels.set(id, distance);
	for (const { id, distance } of dependencies.values()) {
		if (distance < (levels.get(id) ?? Infinity)) levels.set(id, -distance);
	}
	const edges: DependencyEdge[] = [];
	for (const id of levels.keys()) {
		for (const edge of index.outgoing.get(id) ?? []) if (levels.has(edge.to)) edges.push(edge);
	}

	function pathTo(id: string) {
		const forward = (levels.get(id) ?? 0) < 0;
		const reached = forward ? dependencies : dependents;
		const path: ImpactPathEdge[] = [];
		for (let step = reached.get(id); step; step = reached.get(step.edge.to)) {
			const { edge } = step;
			path.push(forward ? { ...reverse(edge), parallelEdges: edge.parallelEdges?.map(reverse) } : edge);
		}
		return forward ? path.reverse() : path;
	}

	return { levels, edges, pathTo };
}

export interface TreeFolder {
	folders: Map<string, TreeFolder>;
	files: Map<string, ProjectNode[]>;
}

export function projectTree(nodes: ProjectNode[]) {
	const root: TreeFolder = { folders: new Map(), files: new Map() };
	const other: ProjectNode[] = [];
	for (const node of nodes) {
		if (!node.file) {
			other.push(node);
			continue;
		}
		let folder = root;
		const path = node.file.split("/");
		path.pop();
		for (const name of path) {
			if (!folder.folders.has(name)) folder.folders.set(name, { folders: new Map(), files: new Map() });
			folder = folder.folders.get(name)!;
		}
		if (!folder.files.has(node.file)) folder.files.set(node.file, []);
		folder.files.get(node.file)!.push(node);
	}
	return { root, other };
}
