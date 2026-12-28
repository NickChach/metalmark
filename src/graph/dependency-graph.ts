export const dependencyKinds = [
  "CALLS", "EXTENDS", "IMPLEMENTS", "IMPORTS", "IPC", "READS", "REFERENCES", "RENDERS", "TESTS", "TYPE_DEPENDS_ON", "WRITES",
] as const;

export type DependencyKind = typeof dependencyKinds[number];

export interface ImportEvidence {
  specifier: string;
  kind: "runtime" | "type-only" | "side-effect" | "dynamic" | "require";
  resolution: "typescript" | "relative-path" | "mdx-declaration" | "node-builtin";
}

export interface GlobalConstructorEvidence {
  global: string;
  destination: "standard-library" | "node-builtin" | "dynamic" | "unknown";
  basis: "global-binding" | "runtime-value" | "ambiguous-binding";
}

interface DependencyEvidence {
  globalConstructor?: GlobalConstructorEvidence;
  file: string;
  line: number;
  column: number;
  import?: ImportEvidence;
  ipc?: { channel: string; role: "invoke" | "handle" | "send" | "listen" };
  bridge?: { name: string; role: "expose" | "access" };
}

interface Dependency {
  from: string;
  kind: DependencyKind;
  to: string;
}

export interface DependencyRelationship extends Dependency {
  evidence: DependencyEvidence;
}

export interface DependencyEdge extends Dependency {
  evidence: readonly DependencyEvidence[];
}

export interface DependencyGraph<Node> {
  nodes: readonly Node[];
  edges: readonly DependencyEdge[];
  outgoing: ReadonlyMap<string, readonly DependencyEdge[]>;
  incoming: ReadonlyMap<string, readonly DependencyEdge[]>;
}

export function dependencyKey({ from, kind, to }: Dependency): string {
  return JSON.stringify([from, kind, to]);
}

export function graphChanges(
  baseline: DependencyGraph<{ id: string }>,
  modified: DependencyGraph<{ id: string }>,
) {
  const baselineIds = new Set(baseline.nodes.map(({ id }) => id));
  const modifiedIds = new Set(modified.nodes.map(({ id }) => id));
  const baselineEdges = new Set(baseline.edges.map(dependencyKey));
  const modifiedEdges = new Set(modified.edges.map(dependencyKey));
  return {
    addedNodeIds: [...modifiedIds].filter(id => !baselineIds.has(id)),
    removedNodeIds: [...baselineIds].filter(id => !modifiedIds.has(id)),
    addedEdges: modified.edges.filter(edge => !baselineEdges.has(dependencyKey(edge))),
    removedEdges: baseline.edges.filter(edge => !modifiedEdges.has(dependencyKey(edge))),
  };
}

export function graphDeltaReport(changes: ReturnType<typeof graphChanges>) {
  const edgeIdentity = ({ from, kind, to }: DependencyEdge): Dependency => ({ from, kind, to });
  return {
    ...changes,
    addedEdges: changes.addedEdges.map(edgeIdentity),
    removedEdges: changes.removedEdges.map(edgeIdentity),
  };
}

export function compareDependencyGraphs(baseline: DependencyGraph<{ id: string }>, modified: DependencyGraph<{ id: string }>) {
  return graphDeltaReport(graphChanges(baseline, modified));
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function buildDependencyGraph<Node extends { id: string }>(
  symbols: readonly Node[],
  relationships: Iterable<DependencyRelationship>,
): DependencyGraph<Node> {
  const nodes = [...symbols].sort((left, right) => compareText(left.id, right.id));
  const outgoing = new Map<string, DependencyEdge[]>();
  const incoming = new Map<string, DependencyEdge[]>();
  for (const { id } of nodes) {
    if (outgoing.has(id)) throw new Error(`Duplicate dependency graph node ${id}.`);
    outgoing.set(id, []);
    incoming.set(id, []);
  }

  const groupedEdges = new Map<string, Dependency & { evidence: DependencyEvidence[] }>();
  for (const { from, kind, to, evidence } of relationships) {
    for (const id of [from, to]) {
      if (!outgoing.has(id)) {
        throw new Error(`Unknown dependency graph node ${id} in ${kind} relationship from ${from} to ${to}.`);
      }
    }

    const key = dependencyKey({ from, kind, to });
    const edge = groupedEdges.get(key);
    if (edge) {
      edge.evidence.push(evidence);
    } else {
      groupedEdges.set(key, { from, kind, to, evidence: [evidence] });
    }
  }

  const edges = [...groupedEdges.values()].sort((left, right) =>
    compareText(left.from, right.from) || compareText(left.kind, right.kind) || compareText(left.to, right.to),
  );

  for (const edge of edges) {
    edge.evidence.sort((left, right) =>
      compareText(left.file, right.file) || left.line - right.line || left.column - right.column,
    );
    outgoing.get(edge.from)!.push(edge);
    incoming.get(edge.to)!.push(edge);
  }

  return { nodes, edges, outgoing, incoming };
}
