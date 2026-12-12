import { useReducer } from "react";
import { initialNavigation, navigate, type NavigationAction } from "../../report-model/navigation";
import type { ProjectIndex } from "../../report-model/project-graph";
import type { RepositoryReport } from "../../report-model/report";

export function useProjectNavigation(index: ProjectIndex, report?: RepositoryReport) {
	const canExplore = (id: string) => index.byId.has(id);
	const [state, dispatch] = useReducer(
		(state: ReturnType<typeof initialNavigation>, action: NavigationAction) =>
			navigate(state, action, { changes: report?.changes ?? [], canExplore }),
		index.initial?.id ?? "",
		initialNavigation,
	);
	return {
		current: state.entries[state.cursor],
		query: state.query,
		canGoBack: state.cursor > 0,
		canGoForward: state.cursor + 1 < state.entries.length,
		canExplore,
		explore: (id: string) => dispatch({ type: "explore", id }),
		dispatch,
	};
}
