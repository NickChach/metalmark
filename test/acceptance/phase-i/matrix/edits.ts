import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFixtureFiles } from "../../../fixtures/write-fixture-files.ts";
import { buildPhaseIFixture } from "./fixture.ts";
import type { Dependent, Edge, GraphReport, MatrixProject } from "./project.ts";

export const writerQuery = ["--symbol", "property:model.ts#Shape%23count", "--edge-kind", "WRITES", "--max-depth", "1", "--no-paths"];

export function checkLiteralKeys({ path, clean, check, fixture: { files, roots } }: MatrixProject, graph: GraphReport) {
  const expectedWriters = roots.flatMap(file => [
    `class:${file}#Counter`, `function:${file}#update`, `function:${file}#writeOnly`, `method:${file}#Counter%23set`,
  ]).sort();
  const writerIds = () => clean<{ dependents: Dependent[] }>("impact", ...writerQuery).dependents.map(({ id }) => id).sort();
  check("relationships.literal-keys", isDeepStrictEqual(writerIds(), expectedWriters), "asserted keys preserve filtered property writers");
  check("reports.repeatability", isDeepStrictEqual(clean<GraphReport>("graph"), graph), "unchanged input repeats the graph report exactly");

  const plain = buildPhaseIFixture();
  writeFixtureFiles(path, plain.files);
  const plainGraph = clean<GraphReport>("graph");
  const edgeIdentity = ({ from, kind, to }: Edge) => [from, kind, to];
  check("relationships.literal-keys", isDeepStrictEqual(plainGraph.nodes.map(n => n.id), graph.nodes.map(n => n.id)), "literal assertions preserve node identity");
  check("relationships.literal-keys", isDeepStrictEqual(plainGraph.edges.map(edgeIdentity), graph.edges.map(edgeIdentity)), "literal assertions preserve graph relationships");
  check("relationships.literal-keys", isDeepStrictEqual(writerIds(), expectedWriters), "plain keys preserve filtered property writers");
  writeFixtureFiles(path, files);
}

export function checkRetargetedCall({ path, clean, check, fixture: { files, price } }: MatrixProject, graph: GraphReport) {
  const named = join(path, "named.tsx");
  writeFileSync(named, files["named.tsx"].replace("function invoke() { return price(); }", "function invoke() { return Card(); }"));
  const changed = clean<GraphReport>("graph");
  const invoke = "function:named.tsx#invoke";
  check("traversal.retargeted-call", isDeepStrictEqual(graph.edges.filter(e => e.from === invoke && e.kind === "CALLS").map(e => e.to),
    [price]), "original caller targets price");
  check("traversal.retargeted-call", isDeepStrictEqual(changed.edges.filter(e => e.from === invoke && e.kind === "CALLS").map(e => e.to),
    ["variable:model.ts#Card"]), "switching the callee removes the old edge and adds the new one");
  const callers = (callee: string) => clean<{ dependents: Dependent[] }>(
    "impact", "--symbol", callee, "--edge-kind", "CALLS", "--max-depth", "1",
  ).dependents;
  check("traversal.retargeted-call", !callers(price).some(({ id }) => id === invoke) && callers("variable:model.ts#Card").some(({ id }) => id === invoke),
    "filtered CLI impact follows the new callee after the edit");
  writeFileSync(named, files["named.tsx"]);
}
