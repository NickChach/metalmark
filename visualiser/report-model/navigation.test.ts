import { expect, test } from "vitest";
import { initialNavigation, navigate, type NavigationAction } from "./navigation";
import { sampleReport } from "./sample-report";

const context = { changes: sampleReport.changes, canExplore: (id: string) => id !== "quoteTotal" };
const changes: NavigationAction = { type: "view", view: "Changes" };

function select(symbolId: string): NavigationAction {
	return { type: "change", selection: { view: "impact-graph", changeId: "quoteTotal", symbolId } };
}

test("implicit first change and explicit root share history, including after Back", () => {
	const opened = navigate(initialNavigation("cartPage"), changes, context);
	expect(navigate(opened, select("quoteTotal"), context)).toBe(opened);
	const dependent = navigate(opened, select("checkout"), context);
	const back = navigate(dependent, { type: "back" }, context);
	expect(navigate(back, select("quoteTotal"), context)).toBe(back);
	expect(navigate(back, { type: "forward" }, context)).toEqual(dependent);
	const branch = navigate(back, select("cartTotal"), context);
	expect(branch.entries[branch.cursor].graph.focus).toBe("cartTotal");
	expect(navigate(branch, { type: "forward" }, context)).toBe(branch);
});

test("a baseline-only root leaves the explorer on the last available symbol", () => {
	const opened = navigate(initialNavigation("cartPage"), changes, context);
	const dependent = navigate(opened, select("checkout"), context);
	const root = navigate(dependent, select("quoteTotal"), context);
	const explorer = navigate(root, { type: "view", view: "Explorer" }, context);
	expect(explorer.entries[explorer.cursor].graph.focus).toBe("checkout");
});

test("diff and explorer transitions preserve depth, direction and the selected dependent", () => {
	const graph = { focus: "quoteTotal", selected: "cartTotal", direction: "Dependents" as const, depth: 3 };
	const explorer = navigate(initialNavigation("quoteTotal"), { type: "graph", selection: graph }, context);
	const diff = navigate(explorer, { type: "diff", id: "quoteTotal" }, context);
	expect(diff.entries[diff.cursor].change.view).toBe("git-diff");
	const back = navigate(diff, { type: "back" }, context);
	expect(back.entries[back.cursor].graph).toEqual(graph);
});
