import { expect, test } from "vitest";
import { impactView, indexChanges } from "./impact-view";
import { indexProject, neighbourhood } from "./project-graph";
import { projectRows, projectSelection } from "./project-view";
import { sampleProject, sampleReport } from "./sample-report";

test("the path endpoint uses the selected snapshot's declaration line", () => {
	const [sample] = sampleReport.changes;
	const index = indexChanges({
		...sampleReport,
		changes: [{
			...sample,
			change: { ...sample.change, baselineLine: 7 },
			dependents: sample.dependents.map(item => ({ ...item, baseline: item.id === "checkout" })),
		}],
	});
	const baseline = impactView(index, { view: "impact-graph", symbolId: "checkout" })!;
	expect(baseline.description).toBe("Transitive dependent / 2 hops");
	expect(baseline.steps.map(step => step.symbolId)).toEqual(["checkout", "orderTotal", "quoteTotal"]);
	expect(baseline.steps.at(-1)).toMatchObject({
		changed: true, evidence: [{ locations: [{ file: "src/pricing.ts", line: 7 }] }],
	});
	expect(baseline.graph).toMatchObject({ directCount: 2, indirectCount: 3 });
	const head = impactView(index, { view: "impact-graph", symbolId: "cartTotal" })!;
	expect(head.steps.at(-1)?.evidence[0].locations[0].line).toBe(18);
});

test("explorer rows preserve direction and the inspector ends on the dependency", () => {
	const index = indexProject(sampleProject);
	const graph = neighbourhood(index, "orderTotal", "Both", 1);
	const rows = projectRows(index, graph.levels, new Map([["quoteTotal", "M"]]));
	expect(rows.get(0)?.[0]).toMatchObject({ id: "quoteTotal", label: "Dependency", changed: true });
	expect(rows.get(1)?.[0]).toMatchObject({ id: "orderTotal", label: "Focus", changed: false });
	expect(rows.get(2)?.map(node => node.label)).toEqual(["Dependent", "Dependent"]);
	const dependency = projectSelection(index, graph, "orderTotal", "quoteTotal");
	expect(dependency.description).toBe("Direct dependency / 1 hop");
	expect(dependency.steps.map(step => step.symbolId)).toEqual(["orderTotal", "quoteTotal"]);
	const dependent = projectSelection(index, graph, "orderTotal", "checkout");
	expect(dependent.steps.map(step => step.symbolId)).toEqual(["checkout", "orderTotal"]);
	const focus = projectSelection(index, graph, "orderTotal", "outside");
	expect(focus.focused).toBe(true);
	expect(focus.steps).toEqual([]);
	expect(focus.related).toHaveLength(3);
});
