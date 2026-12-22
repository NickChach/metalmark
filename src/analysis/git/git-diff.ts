import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { findDependencyCycles, type DependencyCycle } from "../../graph/dependency-cycles.ts";
import { buildDependencyGraph, dependencyKey, type DependencyEdge } from "../../graph/dependency-graph.ts";
import type { ImpactPathEdge } from "../../graph/dependency-reachability.ts";
import { findDependents } from "../../graph/dependency-traversal.ts";
import { mapperRegistrations } from "../../project/content-mappers/registrations.ts";
import { projectRequest, type ProjectInput } from "../../project/project-input.ts";
import { withTypeScriptProject } from "../../project/typescript-project.ts";
import { collectTypeScriptGraph, dependencyGraphOptions, mergeGraphDiagnostics } from "../graph/typescript-graph.ts";
import type { TopLevelSymbol } from "../symbols/typescript-declaration-index.ts";
import { diffLines } from "./diff-lines.ts";
import { gitMapperPermissions } from "./git-mapper-permissions.ts";
import { openGitProject } from "./git-repository.ts";
import { gitSnapshots, type GitSnapshot } from "./git-snapshot.ts";

export type GitComparison = { base: string } & ({ head: string } | { patch: string });
type SnapshotName = "baseline" | "head";

interface SnapshotImpact {
  distance: number;
  path: ImpactPathEdge[];
}

interface GitDependent {
  id: string;
  distance: number;
  baseline?: SnapshotImpact;
  head?: SnapshotImpact;
}

interface DeclarationChange extends TopLevelSymbol {
  status: "added" | "modified" | "deleted";
  baselineLine?: number;
}

interface GitChange extends DeclarationChange {
  dependents: GitDependent[];
  edges: DependencyEdge[];
  cycles: (DependencyCycle & { snapshot: SnapshotName | "both" })[];
}

function analyzeSnapshot(configPath: string, snapshot: GitSnapshot, runExternalCode: boolean) {
  if (snapshot.read(configPath) === undefined) {
    const graph = buildDependencyGraph<ReturnType<typeof collectTypeScriptGraph>["nodes"][number]>([], []);
    return { graph, declarations: new Map<string, string[]>(), diagnostics: [], registrations: [] };
  }
  return withTypeScriptProject({ configFile: configPath, runExternalCode }, context => {
    const graph = collectTypeScriptGraph(context, {
      ...dependencyGraphOptions, includeDeclarationTexts: true,
    });
    return {
      graph,
      registrations: mapperRegistrations(context.project.parsedCommandLine.raw),
      declarations: graph.declarationTexts,
      diagnostics: mergeGraphDiagnostics(graph, context.reportMetadata.diagnostics),
    };
  }, { hostFileSystem: snapshot.host, inputPolicy: "partial" });
}

type SnapshotAnalysis = ReturnType<typeof analyzeSnapshot>;

function dependencyTargets(snapshot: SnapshotAnalysis, id: string) {
  // Compare resolutions in source order. Imports can swap targets without changing the edge set.
  const sites = (snapshot.graph.outgoing.get(id) ?? []).flatMap(edge =>
    edge.evidence.map(({ line, column }) => ({ line, column, edge })),
  );
  sites.sort((a, b) => a.line - b.line || a.column - b.column);
  return sites.map(({ edge }) => dependencyKey(edge));
}

function sameSequence(before: string[], after: string[]) {
  return before.length === after.length && before.every((value, index) => value === after[index]);
}

/** Share snapshot selection and declaration identity without building a full diff for every consumer. */
export function compareGitDeclarations(configFile: ProjectInput, comparison: GitComparison, scratch: string) {
  const request = projectRequest(configFile);
  const { root, configPath } = openGitProject(request.configFile);
  const snapshots = gitSnapshots(root);
  const baseTree = snapshots.tree(comparison.base);
  const baseline = snapshots.revision(baseTree);
  const head = "patch" in comparison
    ? snapshots.patch(baseTree, comparison.patch, scratch)
    : comparison.head === "INDEX" ? snapshots.index()
    : comparison.head === "WORKTREE" ? snapshots.worktree()
    : snapshots.revision(snapshots.tree(comparison.head));
  if (baseline.read(configPath) === undefined && head.read(configPath) === undefined) {
    throw new Error(`The selected snapshots do not contain the project configuration at ${configPath}.`);
  }

  const permissions = gitMapperPermissions(configPath, baseline, head, request.runExternalCode);
  const before = analyzeSnapshot(configPath, baseline, permissions.baseline);
  const after = analyzeSnapshot(configPath, head, permissions.head);
  // Execution can be disabled even when no eligible file triggers TS18068.
  if (!isDeepStrictEqual(before.registrations, after.registrations)) {
    after.diagnostics = [...after.diagnostics, {
      code: "MAPPER_CONFIGURATION_CHANGED", severity: "warning",
      message: "Content mapper registrations differ between snapshots. Dependency comparisons may be incomplete.",
    }];
  }
  const baselineNodes = new Map(before.graph.nodes.map(node => [node.id, node]));
  const nodes = new Map(baselineNodes);
  for (const node of after.graph.nodes) nodes.set(node.id, node);
  const declarations = new Set([...before.declarations.keys(), ...after.declarations.keys()]);
  const declarationsChanged: DeclarationChange[] = [];
  for (const id of [...declarations].sort()) {
    const oldTexts = before.declarations.get(id);
    const newTexts = after.declarations.get(id);
    if (oldTexts && newTexts && sameSequence(oldTexts, newTexts)
      && sameSequence(dependencyTargets(before, id), dependencyTargets(after, id))) continue;
    const node = nodes.get(id);
    if (!node || !("line" in node) || !("column" in node) || node.kind === "ipc-handler") continue;
    const previous = baselineNodes.get(id);
    const baselineLine = previous && "line" in previous ? previous.line : undefined;
    const status = !oldTexts ? "added" : !newTexts ? "deleted" : "modified";
    const { name, kind, file, line, column } = node;
    declarationsChanged.push({ id, name, kind, file, line, column, baselineLine, status });
  }
  return { root, configPath, baseline, head, before, after, nodes, declarationsChanged };
}

export function analyzeGitDiff(configFile: ProjectInput, comparison: GitComparison) {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "metalmark-diff-"));
  const { root, configPath, baseline, head, before, after, nodes, declarationsChanged } =
    compareGitDeclarations(configFile, comparison, scratch.path);
  const baselineImpact = { graph: before.graph, cycles: findDependencyCycles(before.graph) };
  const headImpact = { graph: after.graph, cycles: findDependencyCycles(after.graph) };
  const changes: GitChange[] = [];
  const relatedIds = new Set<string>();
  const paths = new Set<string>();
  for (const change of declarationsChanged) {
    const { id } = change;
    const impact = compareImpact(id, baselineImpact, headImpact);
    relatedIds.add(id);
    for (const { id } of impact.dependents) relatedIds.add(id);
    for (const { members } of impact.cycles) for (const member of members) relatedIds.add(member);
    changes.push({ ...change, ...impact });
    paths.add(change.file);
  }

  const files = [...paths].sort().map(path => {
    const absolute = resolve(dirname(configPath), path);
    return { path, diff: diffLines(baseline.read(absolute) ?? "", head.read(absolute) ?? "", scratch.path) };
  });
  const symbols = [...relatedIds].sort().map(id => ({ id, name: nodes.get(id)?.name ?? id }));
  return {
    configPath,
    repository: basename(root),
    comparison,
    diagnostics: { baseline: before.diagnostics, head: after.diagnostics },
    changes,
    files,
    symbols,
  };
}

export type GitDiffReport = ReturnType<typeof analyzeGitDiff>;

interface ImpactSnapshot {
  graph: SnapshotAnalysis["graph"];
  cycles: DependencyCycle[];
}

function compareImpact(target: string, before: ImpactSnapshot, after: ImpactSnapshot) {
  const dependents = new Map<string, GitDependent>();
  const edges = new Map<string, DependencyEdge>();
  const cycles = new Map<string, GitChange["cycles"][number]>();

  collect("baseline", before);
  collect("head", after);
  return {
    dependents: [...dependents.values()].sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id)),
    edges: [...edges.values()],
    cycles: [...cycles.values()],
  };

  function collect(snapshot: SnapshotName, { graph, cycles: components }: ImpactSnapshot) {
    if (!graph.incoming.has(target)) return;
    const scope = new Set([target]);
    for (const { id, distance, path } of findDependents(graph, [target]).dependents) {
      scope.add(id);
      const dependent = dependents.get(id) ?? { id, distance };
      dependent.distance = Math.min(dependent.distance, distance);
      dependent[snapshot] = { distance, path };
      dependents.set(id, dependent);
    }
    for (const id of scope) {
      for (const edge of graph.outgoing.get(id) ?? []) {
        if (scope.has(edge.to)) edges.set(dependencyKey(edge), edge);
      }
    }
    for (const cycle of components) {
      if (!cycle.members.some(member => scope.has(member))) continue;
      const key = JSON.stringify(cycle);
      cycles.set(key, { ...cycle, snapshot: cycles.has(key) ? "both" : snapshot });
    }
  }
}
