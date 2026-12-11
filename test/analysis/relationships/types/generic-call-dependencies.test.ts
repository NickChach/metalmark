import { expect, test } from "vitest";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

test("tracks indexed request types through instantiated generic calls", () => {
  using fixture = createTempDirectory("generic-requests");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, target: "ES2022", types: [] },
    files: ["worker.ts"],
  }, {
    "worker.ts": [
      "export interface Methods {",
      "  index: { params: { rebuild?: boolean }; result: number };",
      "  open: { params: { path: string }; result: string };",
      "}",
      "class Worker {",
      "  request<K extends keyof Methods>(this: Worker, key: K, ...args: [Methods[K]['params']]): Methods[K]['result'] { throw 0; }",
      "}",
      "function dispatch(worker: Pick<Worker, 'request'>) { return worker.request('index', {}); }",
      "function open(worker: Worker) { return worker.request('open', { path: 'example' }); }",
      "function invalid(worker: Worker) {",
      "  // @ts-expect-error The selected command is invalid.",
      "  return worker.request('missing', {});",
      "}",
      "function result<K extends keyof Methods>(): Methods[K]['result'] { throw 0; }",
      "result<'index'>();",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const target = "property:worker.ts#Methods%23index";
  const evidence = [{ file: "worker.ts", line: 8, column: 76 }];
  const from = "function:worker.ts#dispatch";
  const impact = findDependents(graph, [target], 1, { edgeKinds: new Set(["TYPE_DEPENDS_ON"]) });
  expect(impact.dependents).toEqual([
    { id: "file:worker.ts", distance: 1, targetId: target, path: [{
      from: "file:worker.ts", kind: "TYPE_DEPENDS_ON", to: target,
      evidence: [{ file: "worker.ts", line: 15, column: 8 }],
    }] },
    { id: from, distance: 1, targetId: target, path: [{ from, kind: "TYPE_DEPENDS_ON", to: target, evidence }] },
  ]);
  expect(graph.edges.filter(edge => edge.to === "property:worker.ts#Methods%23open").map(edge => edge.from))
    .toEqual(["function:worker.ts#open"]);
});

test("resolves interface method contracts through direct and mapped calls", () => {
  using fixture = createTempDirectory("interface-methods");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, target: "ES2022", types: [] },
    files: ["api.ts"],
  }, {
    "api.ts": [
      "interface Result { text: string }",
      "interface API {",
      "  search(term: string): Result;",
      "  search(term: number): Result;",
      "}",
      "type Transport = { [K in keyof API]: (...args: Parameters<API[K]>) => Promise<ReturnType<API[K]>> };",
      "type Search = API['search'];",
      "function direct(api: API) { return api.search('keyword'); }",
      "function throughTransport(api: Transport) { return api.search(1); }",
      "interface Different { search(term: number): Result }",
      "function ambiguous(api: API | Different) { return api.search(1); }",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const target = "method:api.ts#API%23search";
  expect(graph.nodes.filter(node => node.id === target)).toHaveLength(1);
  expect(graph.edges.filter(edge => edge.to === target).map(({ from, kind }) => [from, kind])).toEqual([
    ["function:api.ts#direct", "CALLS"],
    ["function:api.ts#throughTransport", "CALLS"],
    ["type-alias:api.ts#Search", "TYPE_DEPENDS_ON"],
  ]);
  expect(graph.edges).toContainEqual(expect.objectContaining({
    from: target, to: "interface:api.ts#Result", kind: "TYPE_DEPENDS_ON",
  }));
});
