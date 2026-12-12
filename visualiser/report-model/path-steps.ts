import type { DependencyKind } from "../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../src/graph/dependency-reachability";
import { edgesForHop } from "./report";

const relationshipLabels: Record<DependencyKind, string> = {
	CALLS: "Calls",
	EXTENDS: "Extends",
	IMPLEMENTS: "Implements",
	IMPORTS: "Imports",
	IPC: "Communicates with",
	READS: "Reads",
	REFERENCES: "References",
	RENDERS: "Renders",
	TESTS: "Tests",
	TYPE_DEPENDS_ON: "Uses the type of",
	WRITES: "Writes to",
};

interface SourceLocation {
	file: string;
	line: number;
	column?: number;
}

export interface DependencyPathStep {
	symbolId: string;
	symbolName: string;
	evidence: readonly {
		description: string;
		locations: readonly SourceLocation[];
	}[];
	changed?: boolean;
}

interface PathEndpoint {
	id: string;
	description: string;
	location?: SourceLocation;
	changed?: boolean;
}

export function pathDescription(level: number, rootDescription: string) {
	if (level === 0) return rootDescription;
	const relation = level < 0 ? "dependency" : "dependent";
	const distance = Math.abs(level);
	return distance === 1 ? `Direct ${relation} / 1 hop` : `Transitive ${relation} / ${distance} hops`;
}

export function pathSteps(
	path: readonly ImpactPathEdge[],
	symbolName: (id: string) => string,
	endpoint: PathEndpoint,
): DependencyPathStep[] {
	const steps: DependencyPathStep[] = path.map(hop => ({
		symbolId: hop.from,
		symbolName: symbolName(hop.from),
		evidence: edgesForHop(hop).map(({ to, kind, evidence }) => ({
			description: `${relationshipLabels[kind]} ${symbolName(to)} at`,
			locations: evidence,
		})),
	}));
	steps.push({
		symbolId: endpoint.id,
		symbolName: symbolName(endpoint.id),
		evidence: [{
			description: endpoint.description,
			locations: endpoint.location ? [endpoint.location] : [],
		}],
		changed: endpoint.changed,
	});
	return steps;
}
