import { expect, test } from "vitest";
import { callRange, filterCalls, indexCalls, siteKey } from "./call-view";
import type { CallSite } from "./report";

const source = { file: "a.ts", line: 2, column: 8 };
const first: CallSite = {
	...source, kind: "CALLS", endLine: 2, endColumn: 14, from: "function:a.ts#outer::run",
	destination: "dynamic", reason: "no-local-target",
	evidence: { basis: "parameter", signature: { origin: "standard-library", file: "lib.d.ts", line: 1, column: 1, kind: "MethodSignature" } },
};
const sites: CallSite[] = [
	first,
	{ ...first, endColumn: 16, destination: "unknown", evidence: undefined },
	{ ...first, file: "b.ts", reason: "unsupported-scope", from: undefined, destination: "node-builtin", evidence: undefined },
];

test("coverage separates unresolved destinations from signatures and deduplicates shared call starts", () => {
	const { locations, counts } = indexCalls({
		name: "example", nodes: [], diagnostics: [], unresolvedCalls: sites,
		edges: [
			{ kind: "CALLS", from: "method", to: "target", evidence: [source, { ...source, column: 12 }] },
			{ kind: "CALLS", from: "owner", to: "target", evidence: [source] },
			{ kind: "READS", from: "other", to: "target", evidence: [{ ...source, column: 22 }] },
		],
	});
	expect(locations).toBe(2);
	expect(counts).toEqual({
		dynamic: 1, unknown: 1, "node-builtin": 1, "standard-library": 0, "external-dependency": 0, "project-local": 0,
	});
});

test("filters intersect, including unattributed calls and distinct ranges sharing a start", () => {
	expect(filterCalls(sites, { file: "a.ts", from: first.from }).map(callRange)).toEqual(["a.ts:2:8–2:14", "a.ts:2:8–2:16"]);
	expect(filterCalls(sites, { destination: "dynamic", reason: "no-local-target" })).toEqual([first]);
	expect(filterCalls(sites, { file: "a.ts", reason: "unsupported-scope" })).toEqual([]);
	expect(filterCalls(sites, { from: "" })).toEqual([sites[2]]);
});

test("matches implementation groups by full range and owner without changing coverage", () => {
	const group = {
		...source, from: first.from, endLine: 2, endColumn: 14, basis: "return-values" as const,
		resolution: "resolved" as const, exhaustive: true, candidates: [{ ...source, id: "a" }],
	};
	const nested = { ...group, endColumn: 16, candidates: [{ ...source, id: "b" }] };
	const other = { ...group, from: "owner", resolution: "unknown" as const, exhaustive: false, candidates: [] };
	const { bySite, groups, locations, counts } = indexCalls({
		name: "example", nodes: [], diagnostics: [], unresolvedCalls: [first], edges: [],
		callImplementations: [group, nested, other],
	});
	expect(bySite.get(siteKey(first))).toEqual(group);
	expect(bySite.get(siteKey(sites[1]))).toEqual(nested);
	expect(bySite.get(siteKey(sites[2]))).toBeUndefined();
	expect(filterCalls(groups.implementations, { resolution: "unknown", from: "owner" })).toEqual([other]);
	expect(locations).toBe(0);
	expect(counts.dynamic).toBe(1);
});

test("keeps global constructor evidence on the corresponding alias and call location", () => {
	const globalConstructor = { global: "TextDecoder", destination: "standard-library", basis: "global-binding" } as const;
	const { groups, locations, counts } = indexCalls({
		name: "example", nodes: [], diagnostics: [],
		edges: [
			{ kind: "CALLS", from: "owner", to: "alias", evidence: [{ ...source, globalConstructor }, { ...source, column: 20 }] },
			{ kind: "READS", from: "owner", to: "other", evidence: [{ ...source, globalConstructor }] },
		],
	});
	expect(groups.aliases).toEqual([{ ...source, from: "owner", to: "alias", ...globalConstructor }]);
	expect(filterCalls(groups.aliases, { global: "TextDecoder", destination: "dynamic" })).toEqual([]);
	expect(groups.implementations).toEqual([]);
	expect(locations).toBe(2);
	expect(counts["standard-library"]).toBe(0);
});
