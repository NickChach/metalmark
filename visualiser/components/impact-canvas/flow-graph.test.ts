import { expect, test } from "vitest";
import { flowGraph } from "./flow-graph";

test("flow preserves parallel evidence, routes arrows by row and highlights only the path", () => {
	const root = { id: "root", name: "root", distance: 0, label: "Custom label", changed: true };
	const caller = { id: "caller", name: "caller", distance: 1, label: "Direct", changed: false };
	const call = { from: "caller", to: "root", kind: "CALLS" as const, evidence: [] };
	const reference = { ...call, kind: "REFERENCES" as const };
	const reverse = { ...call, from: "root", to: "caller" };
	const self = { ...call, from: "root" };
	const { nodes, edges } = flowGraph({
		rows: new Map([[0, [root]], [1, [caller]]]),
		edges: [call, reference, reverse, self],
		selectedId: "caller",
		path: [{ ...call, parallelEdges: [reference] }],
		onSelect: () => {},
	}, { width: 400, height: 300 });

	expect(nodes[0].data).toMatchObject({ inPath: true, selected: false, changed: true, label: "Custom label" });
	expect(nodes[1].data).toMatchObject({ inPath: true, selected: true, changed: false });
	expect(edges.map(edge => [edge.sourceHandle, edge.targetHandle, edge.data?.inPath])).toEqual([
		["top", "bottom", true],
		["top", "bottom", true],
		["bottom", "top", false],
		["top", "top", false],
	]);
});
