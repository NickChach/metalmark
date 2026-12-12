import { expect, test } from "vitest";
import { buildDependencyGraph, type DependencyKind } from "../../src/graph/dependency-graph";
import { indexProject, neighbourhood } from "./project-graph";

function edge(from: string, to: string, line: number, kind: DependencyKind = "CALLS") {
	return { from, to, kind, evidence: { file: "chain.ts", line, column: 1 } };
}

const nodes = ["entry", "root", "middle", "leaf", "other", "isolated"].map(name => ({
	id: name, name, kind: "function", file: "chain.ts",
}));

test("exploring dependencies preserves the original direction, parallel kinds and repeated sites", () => {
	const graph = buildDependencyGraph(nodes, [
		edge("entry", "root", 1), edge("root", "middle", 2), edge("root", "middle", 3),
		edge("root", "middle", 4, "REFERENCES"), edge("middle", "leaf", 5), edge("other", "middle", 6),
	]);
	const project = indexProject({ ...graph, name: "chain", diagnostics: [] });
	const both = neighbourhood(project, "root", "Both", 0);
	expect([...both.levels.keys()].sort()).toEqual(["entry", "leaf", "middle", "root"]);
	expect(both.pathTo("leaf")).toEqual([
		{ ...graph.outgoing.get("root")![0], parallelEdges: [graph.outgoing.get("root")![1]] },
		graph.outgoing.get("middle")![0],
	]);
	expect(both.pathTo("entry")).toEqual(graph.outgoing.get("entry"));
	expect(neighbourhood(project, "root", "Dependencies", 1).edges).toEqual(graph.outgoing.get("root"));
});

test("both directions use the closest route around a cycle and keep each member once", () => {
	const graph = buildDependencyGraph(nodes, [edge("root", "middle", 1), edge("middle", "leaf", 2), edge("leaf", "root", 3)]);
	const project = indexProject({ ...graph, name: "cycle", diagnostics: [] });
	const both = neighbourhood(project, "root", "Both", 0);
	expect(both.levels).toEqual(new Map([["root", 0], ["middle", -1], ["leaf", 1]]));
	expect(both.pathTo("middle")).toEqual(graph.outgoing.get("root"));
	expect(both.pathTo("leaf")).toEqual(graph.outgoing.get("leaf"));
	expect(neighbourhood(project, "isolated", "Both", 0).edges).toEqual([]);
});
