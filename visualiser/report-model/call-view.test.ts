import { expect, test } from "vitest";
import { callRange, filterCalls, indexCalls } from "./call-view";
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
