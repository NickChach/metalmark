import type { DependencyKind } from "../../src/graph/dependency-graph";
import type { ImpactPathEdge } from "../../src/graph/dependency-reachability";
import type { DependencyPathStep } from "../components/dependency-path/DependencyPath";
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

export function pathSteps(path: readonly ImpactPathEdge[], symbolName: (id: string) => string): DependencyPathStep[] {
	return path.map(hop => ({
		symbolId: hop.from,
		symbolName: symbolName(hop.from),
		evidence: edgesForHop(hop).map(({ to, kind, evidence }) => ({
			description: `${relationshipLabels[kind]} ${symbolName(to)} at`,
			locations: evidence,
		})),
	}));
}
