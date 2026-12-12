import type { ImpactSymbol } from "./impact-graph-layout";
import { resolveChange, type ChangeSelection } from "./navigation";
import { pathDescription, pathSteps } from "./path-steps";
import type { RepositoryReport, VisualiserReport } from "./report";

export function indexChanges(report: RepositoryReport | VisualiserReport) {
	const changes = "changes" in report ? report.changes : [report];
	const names = new Map(report.symbols.map(({ id, name }) => [id, name]));
	const symbolName = (id: string) => names.get(id) ?? id;
	const files = changes.map(({ change: { path, status, symbolId } }) => ({
		path, status, symbolId, symbolName: symbolName(symbolId),
	}));
	return { changes, symbolName, files };
}

export function impactView({ changes, symbolName }: ReturnType<typeof indexChanges>, selection: ChangeSelection) {
	const resolved = resolveChange(changes, selection);
	if (!resolved) return undefined;
	const { active, selected, current } = resolved;
	const { change, dependents, edges, cycles } = active;
	const selectedId = selected?.id ?? change.symbolId;
	const changedName = symbolName(change.symbolId);
	const symbols: ImpactSymbol[] = [
		{ id: change.symbolId, name: changedName, distance: 0, label: "Changed", changed: true },
		...dependents.map(({ id, distance }) => ({
			id, name: symbolName(id), distance, label: distance === 1 ? "Direct" : "Transitive", changed: false,
		})),
	];
	const rows = Map.groupBy(symbols, symbol => symbol.distance);
	const directCount = rows.get(1)?.length ?? 0;
	const path = selected?.path ?? [];
	const steps = pathSteps(path, symbolName, {
		id: change.symbolId,
		description: "Changed declaration",
		location: { file: change.path, line: selected?.baseline ? change.baselineLine ?? change.line : change.line },
		changed: true,
	});
	return {
		current, change, changedName, selectedId, cycles, steps,
		graph: {
			changedName, selectedId, rows, edges, path, directCount,
			indirectCount: dependents.length - directCount,
			hasCycles: cycles && cycles.length > 0,
		},
		baseline: selected?.baseline,
		description: pathDescription(selected?.distance ?? 0, "Changed symbol"),
	};
}

export type ImpactGraphData = NonNullable<ReturnType<typeof impactView>>["graph"];
