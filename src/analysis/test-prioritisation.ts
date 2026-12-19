import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dependencyKinds, type DependencyEdge, type DependencyKind } from "../graph/dependency-graph.ts";
import { impactPath, traceDependents, type ImpactPathEdge, type IncomingGraph } from "../graph/dependency-reachability.ts";
import { UnknownSymbolIdError } from "../graph/dependency-traversal.ts";
import type { ProjectInput } from "../project/project-input.ts";
import { compareGitDeclarations, type GitComparison } from "./git/git-diff.ts";
import { buildTypeScriptGraph } from "./graph/typescript-graph.ts";

interface TestReason {
  targetId: string;
  distance: number;
  path: ImpactPathEdge[];
  snapshot?: "baseline" | "head";
}

interface TestSnapshot {
  graph: IncomingGraph;
  snapshot?: TestReason["snapshot"];
}

const applicationEdges = new Set<DependencyKind>(dependencyKinds.filter(kind => kind !== "TESTS"));

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function warnings(edges: readonly DependencyEdge[], hasDiagnostics: boolean) {
  const messages: string[] = [];
  if (!edges.some(edge => edge.kind === "TESTS")) {
    messages.push("No supported test calls found. Check that the selected project includes your tests.");
  }
  if (hasDiagnostics) messages.push("Project diagnostics may affect test discovery. Review the diagnostics before selecting tests.");
  return messages;
}

/** One shortest explanation per file and target. Visit the head first to prefer it on ties. */
export function prioritiseTests(targetIds: readonly string[], snapshots: readonly TestSnapshot[]) {
  const files = new Map<string, TestReason[]>();
  for (const targetId of targetIds) {
    const best = new Map<string, TestReason>();
    for (const { graph, snapshot } of snapshots) {
      if (!graph.incoming.has(targetId)) continue;
      // A file can have CALLS from skipped tests, hooks or module initialisation. Only
      // an explicit TESTS edge establishes the first hop, even if a shorter CALLS path exists.
      const reached = traceDependents(graph, [targetId], undefined, applicationEdges, true);
      function collect(id: string, distance: number) {
        for (const edge of graph.incoming.get(id) ?? []) {
          if (edge.kind !== "TESTS") continue;
          const file = edge.evidence[0].file;
          const previous = best.get(file);
          if (previous && previous.distance <= distance) continue;
          best.set(file, { targetId, distance, ...(snapshot && { snapshot }), path: [edge, ...impactPath(reached, id)] });
        }
      }
      collect(targetId, 1);
      for (const step of reached.values()) collect(step.id, step.distance + 1);
    }
    for (const [file, reason] of best) {
      const reasons = files.get(file) ?? [];
      reasons.push(reason);
      files.set(file, reasons);
    }
  }

  return Array.from(files, ([file, reasons]) => {
    reasons.sort((a, b) => a.distance - b.distance || compareText(a.targetId, b.targetId));
    return { file, distance: reasons[0].distance, reasons };
  }).sort((a, b) => a.distance - b.distance || compareText(a.file, b.file));
}

export function testsForSymbols(configFile: ProjectInput, requestedIds: readonly string[]) {
  const graph = buildTypeScriptGraph(configFile, {
    includeDiagnostics: true, includeParameterSignatures: false, includeInferredTypes: false,
  });
  const targetIds = [...new Set(requestedIds)].sort();
  for (const id of targetIds) {
    if (!graph.incoming.has(id)) throw new UnknownSymbolIdError(id);
  }
  return {
    configPath: graph.configPath, advisory: true, targetIds, diagnostics: graph.diagnostics,
    warnings: warnings(graph.edges, !!graph.diagnostics?.length),
    tests: prioritiseTests(targetIds, [{ graph }]),
  };
}

export function testsForChanges(configFile: ProjectInput, comparison: GitComparison) {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "metalmark-tests-"));
  const { configPath, before, after, declarationsChanged } = compareGitDeclarations(configFile, comparison, scratch.path);
  const targetIds = declarationsChanged.map(change => change.id);
  return {
    configPath, advisory: true, comparison, targetIds,
    diagnostics: { baseline: before.diagnostics, head: after.diagnostics },
    warnings: warnings(after.graph.edges, before.diagnostics.length + after.diagnostics.length > 0),
    tests: prioritiseTests(targetIds, [
      { graph: after.graph, snapshot: "head" },
      { graph: before.graph, snapshot: "baseline" },
    ]),
  };
}
