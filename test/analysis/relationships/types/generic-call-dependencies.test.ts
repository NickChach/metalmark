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

test("tracks every key argument sharing an indexed type parameter", () => {
  using fixture = createTempDirectory("generic-pair");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: { strict: true, types: [] } }, {
    "options.ts": [
      "interface Options { name: string; retries: number; unused: boolean }",
      "declare function pair<K extends keyof Options>(first: K, second: K): Options[K][];",
      'pair("name", "retries");',
      'pair("retries", "name");',
      'pair<"name" | "retries">("name", "retries");',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const keys = graph.edges.filter(edge => edge.from === "file:options.ts" && edge.kind === "TYPE_DEPENDS_ON");
  expect(keys.map(edge => [edge.to, edge.evidence.map(site => [site.line, site.column])])).toEqual([
    ["property:options.ts#Options%23name", [[3, 6], [4, 17], [5, 6]]],
    ["property:options.ts#Options%23retries", [[3, 14], [4, 6], [5, 6]]],
  ]);
});

test("tracks a generic key through parentheses on either side of the signature", () => {
  using fixture = createTempDirectory("parenthesised-keys");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: { types: [] } }, {
    "options.ts": [
      "interface Options { size: number; name: string }",
      "declare function param<K extends keyof Options>(key: ((K))): Options[K];",
      "declare function index<K extends keyof Options>(key: K): Options[((K))];",
      'function a() { return param("size"); }',
      'function b() { return index("size"); }',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.incoming.get("property:options.ts#Options%23size")?.map(edge => [edge.kind, edge.from])).toEqual([
    ["TYPE_DEPENDS_ON", "function:options.ts#a"],
    ["TYPE_DEPENDS_ON", "function:options.ts#b"],
  ]);
  expect(graph.incoming.get("property:options.ts#Options%23name")).toEqual([]);
});
