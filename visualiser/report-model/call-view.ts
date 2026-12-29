import type { GlobalConstructorEvidence } from "../../src/graph/dependency-graph";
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

export type Implementation = NonNullable<ProjectReport["callImplementations"]>[number];
type ConstructorSite = Pick<CallSite, "file" | "line" | "column" | "from"> & GlobalConstructorEvidence & { to: string };
export type EvidenceSite = CallSite | Implementation | ConstructorSite;

export const views = {
	unresolved: "Calls without a local edge",
	implementations: "Implementations",
	aliases: "Global constructor aliases",
};

type Filter = "destination" | "reason" | "file" | "from" | "resolution" | "basis" | "global";
type Filters = Partial<Record<Filter, string>>;

export interface CallSelection {
	view?: keyof typeof views;
	filters: Filters;
	position: number;
}

export function callRange(site: EvidenceSite) {
	const start = `${site.file}:${site.line}:${site.column}`;
	return "endLine" in site ? `${start}–${site.endLine}:${site.endColumn}` : start;
}

export function siteKey(site: EvidenceSite) {
	return JSON.stringify([callRange(site), site.from, "to" in site ? site.to : undefined]);
}

export function callLabels(site: EvidenceSite) {
	if ("resolution" in site) return [site.resolution, `${site.candidates.length} candidate${site.candidates.length === 1 ? "" : "s"}`];
	return "reason" in site ? [destinations[site.destination], reasons[site.reason]] : [site.global, destinations[site.destination]];
}

export function indexCalls({ edges, unresolvedCalls = [], callImplementations = [] }: ProjectReport) {
	const starts = new Set<string>();
	const aliases: ConstructorSite[] = [];
	for (const { kind, from, to, evidence } of edges) {
		if (kind !== "CALLS") continue;
		for (const { file, line, column, globalConstructor } of evidence) {
			starts.add(`${file}:${line}:${column}`);
			if (globalConstructor) aliases.push({ file, line, column, from, to, ...globalConstructor });
		}
	}
	const counts: Record<CallSite["destination"], number> = {
		"standard-library": 0, "node-builtin": 0, "external-dependency": 0, "project-local": 0, dynamic: 0, unknown: 0,
	};
	for (const site of unresolvedCalls) counts[site.destination]++;
	// Nested invocations may share a start, and one expression can have multiple owners.
	const bySite = new Map(callImplementations.map(site => [siteKey(site), site]));
	return { locations: starts.size, counts, bySite, groups: { unresolved: unresolvedCalls, implementations: callImplementations, aliases } };
}

function field(site: EvidenceSite, key: Filter) {
	const fields: Partial<Record<Filter, string>> = site;
	return fields[key] ?? "";
}

export function callControls(sites: readonly EvidenceSite[], view: keyof typeof views) {
	function options(key: Filter) {
		return [...new Set(sites.map(site => field(site, key)))].sort().map(value => [value, value || "No recorded symbol"]);
	}
	const destination = { key: "destination", label: "Destination", options: Object.entries(destinations) } as const;
	const specific = {
		unresolved: [destination, { key: "reason", label: "Missing edge reason", options: Object.entries(reasons) }],
		implementations: [
			{ key: "resolution", label: "Resolution", options: options("resolution") },
			{ key: "basis", label: "Implementation basis", options: options("basis") },
		],
		aliases: [destination, { key: "global", label: "Global constructor", options: options("global") }],
	} as const;
	return [
		...specific[view],
		{ key: "file", label: "Source file", options: options("file") },
		{ key: "from", label: "Enclosing symbol", options: options("from") },
	] as const;
}

export function filterCalls(sites: readonly EvidenceSite[], filters: Filters) {
	const entries = Object.entries(filters) as [Filter, string][];
	return sites.filter(site => entries.every(([key, value]) => field(site, key) === value));
}
