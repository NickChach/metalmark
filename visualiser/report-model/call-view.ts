import type { CallSite, ProjectReport } from "./report";

export const destinations = {
	"standard-library": "Standard library",
	"node-builtin": "Node.js built-in",
	"external-dependency": "External dependency",
	"project-local": "Project-local",
	dynamic: "Dynamic",
	unknown: "Unknown",
} satisfies Record<CallSite["destination"], string>;

export const reasons = {
	"no-local-target": "No local target",
	"unsupported-scope": "Unsupported scope",
} satisfies Record<CallSite["reason"], string>;

type Filter = "destination" | "reason" | "file" | "from";
type Filters = Partial<Record<Filter, string>>;

export interface CallSelection {
	filters: Filters;
	position: number;
}

export function callRange(site: CallSite) {
	return `${site.file}:${site.line}:${site.column}–${site.endLine}:${site.endColumn}`;
}

export function indexCalls({ edges, unresolvedCalls = [] }: ProjectReport) {
	// Shared owners may repeat a location. Nested invocations may share a start, too.
	const starts = new Set<string>();
	for (const edge of edges) {
		if (edge.kind !== "CALLS") continue;
		for (const { file, line, column } of edge.evidence) starts.add(`${file}:${line}:${column}`);
	}
	const files = new Set<string>();
	const owners = new Set<string>();
	const counts: Record<CallSite["destination"], number> = {
		"standard-library": 0, "node-builtin": 0, "external-dependency": 0, "project-local": 0, dynamic: 0, unknown: 0,
	};
	for (const site of unresolvedCalls) {
		files.add(site.file);
		owners.add(site.from ?? "");
		counts[site.destination]++;
	}
	const controls = [
		{ key: "destination", label: "Destination", options: Object.entries(destinations) },
		{ key: "reason", label: "Missing edge reason", options: Object.entries(reasons) },
		{ key: "file", label: "Source file", options: [...files].sort().map(file => [file, file]) },
		{ key: "from", label: "Enclosing symbol", options: [...owners].sort().map(id => [id, id || "No recorded symbol"]) },
	] as const;
	return { locations: starts.size, counts, controls };
}

export function filterCalls(sites: readonly CallSite[], filters: Filters) {
	const entries = Object.entries(filters) as [Filter, string][];
	return sites.filter(site => entries.every(([key, value]) => (site[key] ?? "") === value));
}
