import type { CallSelection } from "./call-view";
import type { Direction } from "./project-graph";
import type { ImpactView } from "./report";

export interface GraphSelection {
	focus: string;
	selected: string;
	direction: Direction;
	depth: number;
}

export interface ChangeSelection {
	changeId?: string;
	symbolId?: string;
	view: "impact-graph" | "git-diff";
}

export function resolveChange(changes: readonly ImpactView[], selection: ChangeSelection) {
	const active = changes.find(({ change }) => change.symbolId === selection.changeId) ?? changes[0];
	if (!active) return undefined;
	const selected = active.dependents.find(({ id }) => id === selection.symbolId);
	// The root has a single representation, even when selected explicitly on the canvas.
	const current = { view: selection.view, changeId: active.change.symbolId, symbolId: selected?.id };
	return { active, selected, current };
}

interface Location {
	view: "Explorer" | "Changes" | "Cycles" | "Calls";
	calls: CallSelection;
	graph: GraphSelection;
	change: ChangeSelection;
}

interface NavigationState {
	entries: Location[];
	cursor: number;
	query: string;
}

export type NavigationAction =
	| { type: "back" | "forward" }
	| { type: "search"; query: string }
	| { type: "view"; view: Location["view"] }
	| { type: "explore" | "diff"; id: string }
	| { type: "graph"; selection: GraphSelection }
	| { type: "calls"; selection: CallSelection }
	| { type: "change"; selection: ChangeSelection };

interface NavigationContext {
	changes: readonly ImpactView[];
	canExplore: (id: string) => boolean;
}

export function initialNavigation(focus: string): NavigationState {
	return {
		entries: [{
			view: "Explorer",
			calls: { filters: {}, position: 0 },
			graph: { focus, selected: focus, depth: 1, direction: "Both" },
			change: { view: "impact-graph" },
		}],
		cursor: 0,
		query: "",
	};
}

function sameLocation(a: Location, b: Location) {
	return a.view === b.view && a.calls === b.calls && a.graph.focus === b.graph.focus && a.graph.selected === b.graph.selected
		&& a.graph.direction === b.graph.direction && a.graph.depth === b.graph.depth
		&& a.change.view === b.change.view && a.change.changeId === b.change.changeId
		&& a.change.symbolId === b.change.symbolId;
}

export function navigate(state: NavigationState, action: NavigationAction, context: NavigationContext): NavigationState {
	const { entries, cursor } = state;
	const current = entries[cursor];
	const { graph, change } = current;

	function visit(update: Partial<Location>, query = state.query) {
		const next = { ...current, ...update };
		if (sameLocation(current, next)) return query === state.query ? state : { ...state, query };
		return { entries: [...entries.slice(0, cursor + 1), next], cursor: cursor + 1, query };
	}

	switch (action.type) {
		case "back":
			return cursor > 0 ? { ...state, cursor: cursor - 1 } : state;
		case "forward":
			return cursor + 1 < entries.length ? { ...state, cursor: cursor + 1 } : state;
		case "search":
			return { ...state, query: action.query };
		case "explore":
			return visit({ view: "Explorer", graph: { ...graph, focus: action.id, selected: action.id } }, "");
		case "graph":
			return visit({ graph: action.selection });
		case "diff":
			return visit({ view: "Changes", change: { changeId: action.id, view: "git-diff" } });
		case "view": {
			if (action.view !== "Changes") return visit({ view: action.view });
			const target = current.view === "Explorer" && [graph.selected, graph.focus].find(id =>
				context.changes.some(({ change }) => change.symbolId === id));
			const selection = target && target !== change.changeId
				? { changeId: target, view: "impact-graph" as const } : change;
			return visit({ view: "Changes", change: resolveChange(context.changes, selection)?.current ?? selection });
		}
		case "calls":
			return visit({ calls: action.selection });
		case "change": {
			const next = resolveChange(context.changes, action.selection)?.current;
			if (!next) return state;
			const id = next.symbolId ?? next.changeId;
			if (context.canExplore(id) && (next.changeId !== change.changeId || next.symbolId !== change.symbolId)) {
				return visit({ change: next, graph: { ...graph, focus: id, selected: id } }, "");
			}
			return visit({ change: next });
		}
	}
}
