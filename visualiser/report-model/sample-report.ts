import { buildDependencyGraph } from "../../src/graph/dependency-graph";
import type { DependencyRelationship } from "../../src/graph/dependency-graph";
import { findDependents } from "../../src/graph/dependency-traversal";
import type { VisualiserReport } from "./report";

const symbols = ["quoteTotal", "cartTotal", "orderTotal", "cartPage", "checkout", "orderApi"].map((name) => ({
	id: name,
	name,
}));

const calls: DependencyRelationship[] = [
	{ from: "cartTotal", to: "quoteTotal", kind: "CALLS", evidence: { file: "src/cart.ts", line: 16, column: 9 } },
	{ from: "orderTotal", to: "quoteTotal", kind: "CALLS", evidence: { file: "src/orders.ts", line: 42, column: 9 } },
	{ from: "cartPage", to: "cartTotal", kind: "CALLS", evidence: { file: "src/cart-page.ts", line: 14, column: 16 } },
	{ from: "checkout", to: "orderTotal", kind: "CALLS", evidence: { file: "src/checkout.ts", line: 24, column: 16 } },
	{ from: "orderApi", to: "orderTotal", kind: "CALLS", evidence: { file: "src/order-api.ts", line: 31, column: 16 } },
];

const change: VisualiserReport["change"] = {
	path: "src/pricing.ts",
	status: "M",
	symbolId: "quoteTotal",
	line: 18,
	diffSummary: "quoteTotal signature and implementation",
	diff: [
		{ kind: "context", line: 18, text: "export function quoteTotal(" },
		{ kind: "context", line: 19, text: "  items: CartItem[]," },
		{ kind: "deletion", line: 20, text: "  includeTax: boolean," },
		{ kind: "addition", line: 20, text: "  taxMode: TaxMode," },
		{ kind: "context", line: 21, text: "): number {" },
		{ kind: "deletion", line: 22, text: "  return subtotal(items) + (includeTax ? tax(items) : 0);" },
		{ kind: "addition", line: 22, text: '  return subtotal(items) + (taxMode === "inclusive" ? tax(items) : 0);' },
		{ kind: "context", line: 23, text: "}" },
	],
};

const graph = buildDependencyGraph(symbols, calls);
const { dependents } = findDependents(graph, [change.symbolId]);

export const sampleReport: VisualiserReport = {
	repository: "shopfront",
	comparison: "main...HEAD",
	change,
	symbols,
	dependents,
	edges: graph.edges,
	cycles: [],
};

export const sampleProject = {
	name: sampleReport.repository,
	nodes: symbols.map(symbol => {
		const site = calls.find(call => call.from === symbol.id)?.evidence;
		return { ...symbol, kind: "function", file: site?.file ?? change.path, line: site?.line ?? change.line };
	}),
	edges: graph.edges,
	diagnostics: [],
};

export const sampleComparison = {
	report: { ...sampleReport, changes: [sampleReport] },
	diagnostics: { baseline: [], head: [] },
};
