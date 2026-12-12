import type { ImpactSymbol } from "./impact-graph-layout";
import { pathDescription, pathSteps } from "./path-steps";
import type { neighbourhood, ProjectIndex } from "./project-graph";

type Neighbourhood = ReturnType<typeof neighbourhood>;

function relation(level: number) {
	return level === 0 ? "Focus" : level < 0 ? "Dependency" : "Dependent";
}

export function projectRows(
	{ byId }: ProjectIndex,
	levels: Neighbourhood["levels"],
	status: ReadonlyMap<string, string>,
) {
	const rows = new Map<number, ImpactSymbol[]>();
	let top = 0;
	for (const level of levels.values()) top = Math.min(level, top);
	for (const [id, level] of levels) {
		const node = byId.get(id)!;
		const row = level - top;
		if (!rows.has(row)) rows.set(row, []);
		rows.get(row)!.push({
			id,
			name: node.name,
			distance: Math.abs(level),
			label: relation(level),
			status: status.get(id),
			changed: status.has(id),
			title: node.file && node.line ? `${node.name} · ${node.file}:${node.line}` : node.name,
		});
	}
	return rows;
}

export function projectSelection(
	{ byId }: ProjectIndex,
	{ levels, pathTo }: Neighbourhood,
	focus: string,
	selectedId: string,
) {
	const root = byId.get(focus)!;
	const selected = levels.has(selectedId) ? byId.get(selectedId)! : root;
	const level = levels.get(selected.id)!;
	const path = pathTo(selected.id);
	const end = level < 0 ? selected : root;
	const steps = level === 0 ? [] : pathSteps(path, id => byId.get(id)!.name, {
		id: end.id,
		description: end.kind,
		location: end.file && end.line ? { file: end.file, line: end.line, column: end.column } : undefined,
	});
	const related = [];
	if (level === 0) {
		for (const [id, value] of levels) {
			if (Math.abs(value) === 1) related.push({ node: byId.get(id)!, label: relation(value) });
		}
	}
	return {
		root, selected, path, steps, related,
		focused: level === 0,
		description: pathDescription(level, "Focused " + selected.kind),
	};
}
