import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import { graphDeltaReport } from "../../../src/reporting.ts";
import { graphChanges } from "../../../src/graph/dependency-graph.ts";
import { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

const electron = {
  "node_modules/electron/package.json": '{ "name": "electron", "types": "index.d.ts" }',
  "node_modules/electron/index.d.ts": [
    "type Listener = (...args: unknown[]) => unknown;",
    "export const ipcMain: { handle(channel: string, listener: Listener): void; on(channel: string, listener: Listener): void };",
    "export const ipcRenderer: { invoke(channel: string): Promise<unknown>; on(channel: string, listener: Listener): void; send(channel: string): void };",
    "export const contextBridge: { exposeInMainWorld(name: string, api: unknown): void };",
    "export interface WebContents { send(channel: string): void }",
  ].join("\n"),
};
const compilerOptions = { strict: true, target: "ES2022", module: "Node16", types: [] };

test("attributes IPC and bridge accesses in defaults to the binding they initialize", () => {
  using fixture = createTempDirectory("ipc-binding-owners");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions, files: ["app.ts"] }, {
    ...electron,
    "app.ts": [
      'import { contextBridge, ipcRenderer } from "electron";',
      'contextBridge.exposeInMainWorld("api", {});',
      "declare global { interface Window { api: number } }",
      "declare const value: { a?: unknown; b?: unknown };",
      'export const { a = ipcRenderer.invoke("search"), b } = value;',
      "export const { a: c = window.api, b: d } = value;",
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(edge => edge.kind === "IPC").map(({ from, to }) => [from, to])).toEqual([
    ["variable:app.ts#a", "ipc-channel:invoke:search"],
    ["variable:app.ts#c", "ipc-bridge:api"],
  ]);
});

test("traces Electron requests and events and exposes channel mismatches", () => {
  using fixture = createTempDirectory("electron-ipc");
  const preload = [
    'import * as electron from "electron";',
    "const api = {",
    '  search: () => electron.ipcRenderer.invoke("library:search"),',
    '  listen: () => electron.ipcRenderer.on("worker:event", () => {}),',
    '  send: () => electron.ipcRenderer.send("worker:event"),',
    "};",
    'function dynamic(channel: string) { return electron.ipcRenderer.invoke(channel); }',
    'function shadow(electron: { ipcRenderer: { invoke(key: string): void } }) { electron.ipcRenderer.invoke("other"); }',
  ].join("\n");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions,
    files: ["preload.ts", "main.ts"],
  }, {
    ...electron,
    "preload.ts": preload,
    "main.ts": [
      'import { ipcMain as main, type WebContents } from "electron";',
      "function handlers() {",
      "  const handle = (channel: string, listener: () => unknown) => main.handle(channel, () => listener());",
      '  handle("library:search", () => 1);',
      '  main.on("worker:event", () => {});',
      "}",
      'function publish(contents: WebContents) { contents.send("worker:event"); }',
      'function local(contents: { send(key: string): void }) { contents.send("other"); }',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const search = "ipc-channel:invoke:library:search";
  const event = "ipc-channel:event:worker:event";
  const send = "ipc-channel:send:worker:event";
  const handlers = "function:main.ts#handlers";
  const searchHandler = "ipc-handler:main.ts#invoke:library:search";
  const eventHandler = "ipc-handler:main.ts#send:worker:event";
  const publish = "function:main.ts#publish";
  const preloadSearch = "property:preload.ts#api.search";
  const endpoints = graph.edges.filter(edge => edge.kind === "IPC");
  expect(endpoints.map(({ from, to }) => [from, to])).toEqual([
    [handlers, searchHandler], [handlers, eventHandler], [event, publish], [search, searchHandler], [send, eventHandler],
    ["property:preload.ts#api.listen", event], [preloadSearch, search], ["property:preload.ts#api.send", send],
  ]);
  expect(endpoints.find(edge => edge.from === search)?.evidence).toEqual([
    { file: "main.ts", line: 4, column: 10, ipc: { role: "handle", channel: "library:search" } },
  ]);
  expect(graph.edges.find(edge => edge.from === searchHandler && edge.kind === "CALLS"
    && edge.to === handlers + "::<callback>")?.evidence).toEqual([{ file: "main.ts", line: 3, column: 91 }]);
  expect(findDependents(graph, [searchHandler], undefined, { edgeKinds: new Set(["IPC"]) }).dependents)
    .toContainEqual(expect.objectContaining({ id: preloadSearch, distance: 2 }));

  writeFileSync(join(fixture.path, "preload.ts"), preload.replace("library:search", "library:renamed"));
  const changed = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(changed.diagnostics).toBeUndefined();
  const delta = graphDeltaReport(graphChanges(graph, changed));
  expect(delta.addedNodeIds).toEqual(["ipc-channel:invoke:library:renamed"]);
  expect(delta.removedEdges).toEqual([{ from: preloadSearch, kind: "IPC", to: search }]);
  expect(findDependents(changed, [searchHandler], undefined, { edgeKinds: new Set(["IPC"]) }).dependents)
    .not.toContainEqual(expect.objectContaining({ id: preloadSearch }));
}, 15_000);

test("keeps callback dependencies local to their IPC registration and preserves shared wrapper calls", () => {
  using fixture = createTempDirectory("ipc-handler-impact");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions, files: ["main.ts", "preload.ts"] }, {
    ...electron,
    "main.ts": [
      'import { ipcMain } from "electron";',
      "function checked(run: () => unknown) { return run(); }",
      "function search() { return 1; }",
      "const selection = { active: 2 };",
      "function handlers() {",
      "  const register = (callback: () => unknown, name: string) => ipcMain.handle(name, () => checked(callback));",
      '  register(() => search(), "search");',
      '  register(() => selection.active, "state");',
      "}",
    ].join("\n"),
    "preload.ts": [
      'import { ipcRenderer } from "electron";',
      'const api = { search: () => ipcRenderer.invoke("search"), state: () => ipcRenderer.invoke("state") };',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const preloadImpact = (target: string) => findDependents(graph, [target]).dependents
    .filter(({ id }) => id.startsWith("property:preload.ts#")).map(({ id }) => id);
  expect(preloadImpact("function:main.ts#search")).toEqual(["property:preload.ts#api.search"]);
  expect(preloadImpact("property:main.ts#selection.active")).toEqual(["property:preload.ts#api.state"]);
  expect(preloadImpact("function:main.ts#checked")).toEqual(["property:preload.ts#api.search", "property:preload.ts#api.state"]);
});

test("traces IPC impact through callbacks imported as namespace members", () => {
  using fixture = createTempDirectory("ipc-namespace-handlers");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    ...electron,
    "handlers.ts": "export function search() { return 1; }\nexport const save = () => 2;",
    "main.ts": [
      'import { ipcMain } from "electron";',
      'import * as handlers from "./handlers";',
      'ipcMain.handle("search", handlers.search);',
      'ipcMain.handle("save", handlers[("save" as const)]);',
    ].join("\n"),
    "preload.ts": [
      'import { ipcRenderer } from "electron";',
      'export function search() { return ipcRenderer.invoke("search"); }',
      'export function save() { return ipcRenderer.invoke("save"); }',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  for (const [channel, kind] of [["search", "function"], ["save", "variable"]]) {
    const target = `${kind}:handlers.ts#${channel}`;
    const impact = findDependents(graph, [target], undefined, { edgeKinds: new Set(["IPC"]) });
    expect(impact.dependents.filter(({ id }) => id.startsWith("function:preload.ts#")))
      .toEqual([expect.objectContaining({ id: `function:preload.ts#${channel}`, distance: 3 })]);
  }
});

test("attributes an event publication to the IPC handler that publishes it", () => {
  using fixture = createTempDirectory("ipc-handler-events");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    ...electron,
    "main.ts": [
      'import { ipcMain, type WebContents } from "electron";',
      "function status() { return 1; }",
      "function register(contents: WebContents) {",
      '  ipcMain.handle("save", () => contents.send("saved"));',
      '  ipcMain.handle("status", () => status());',
      "}",
    ].join("\n"),
    "preload.ts": [
      'import { ipcRenderer } from "electron";',
      'export function listen() { ipcRenderer.on("saved", () => {}); }',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const channel = "ipc-channel:event:saved";
  const handler = "ipc-handler:main.ts#invoke:save";
  const listener = "function:preload.ts#listen";
  expect(graph.outgoing.get(channel)).toEqual([expect.objectContaining({ to: handler })]);
  expect(findDependents(graph, [handler]).dependents.map(({ id }) => id)).toContain(listener);
  expect(findDependents(graph, ["function:main.ts#status"]).dependents.map(({ id }) => id)).not.toContain(listener);
});

test("tracks renderer globals through contextBridge even when an exposure is renamed", () => {
  using fixture = createTempDirectory("electron-context-bridge");
  const preload = [
    'import { contextBridge as bridge, ipcRenderer } from "electron";',
    'const api = { search: () => ipcRenderer.invoke("search") };',
    'bridge.exposeInMainWorld("pdfSearch", api);',
  ].join("\n");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions, files: ["preload.ts", "renderer.ts"] }, {
    ...electron,
    "preload.ts": preload,
    "renderer.ts": [
      "export {};",
      "declare global { interface Window { pdfSearch: { search(): unknown } } }",
      "export function mount() { return window.pdfSearch; }",
      "export function unrelated(globals: { local: boolean }) { return (globalThis as unknown as typeof globals).local; }",
      "export function shadow(window: Window) { return window.pdfSearch; }",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const api = "property:preload.ts#api.search";
  const mount = "function:renderer.ts#mount";
  const bridge = "ipc-bridge:pdfSearch";
  const before = findDependents(graph, [api], undefined, { edgeKinds: new Set(["IPC"]) }).dependents;
  expect(before.map(({ id }) => id)).toEqual([bridge, mount]);
  expect(graph.nodes.filter(node => node.kind === "ipc-bridge").map(node => node.id)).toEqual([bridge]);

  writeFileSync(join(fixture.path, "preload.ts"), preload.replace("pdfSearch", "pdfLookup"));
  const edited = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(edited.diagnostics).toBeUndefined();
  expect(edited.edges.filter(edge => edge.kind === "IPC" && edge.to === bridge).map(edge => edge.from)).toEqual([mount]);
  expect(edited.edges.filter(edge => edge.kind === "IPC" && edge.from === bridge)).toEqual([]);
  expect(findDependents(edited, [api], undefined, { edgeKinds: new Set(["IPC"]) }).dependents.map(({ id }) => id))
    .toEqual(["ipc-bridge:pdfLookup"]);
});

test("keeps inline context bridge dependencies scoped to each exposure", () => {
  using fixture = createTempDirectory("inline-context-bridge");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions, files: ["main.ts", "preload.ts", "renderer.ts"] }, {
    ...electron,
    "main.ts": [
      'import { ipcMain } from "electron";',
      'ipcMain.handle("search", () => 1);',
      'ipcMain.handle("save", () => 2);',
    ].join("\n"),
    "preload.ts": [
      'import { contextBridge, ipcRenderer } from "electron";',
      'contextBridge.exposeInMainWorld("searchApi", { run: () => ipcRenderer.invoke("search") });',
      'contextBridge.exposeInMainWorld("saveApi", ({ run() { return ipcRenderer.invoke("save"); } } as const));',
    ].join("\n"),
    "renderer.ts": [
      "declare global { interface Window { searchApi: { run(): unknown }; saveApi: { run(): unknown } } }",
      "export function search() { return window.searchApi.run(); }",
      "export function save() { return window.saveApi.run(); }",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();

  for (const name of ["search", "save"]) {
    const channel = `ipc-channel:invoke:${name}`;
    const edges = graph.outgoing.get(`ipc-bridge:${name}Api`);
    expect(edges?.map(({ kind, to }) => [kind, to])).toEqual([["IPC", channel]]);
    const impact = findDependents(graph, [`ipc-handler:main.ts#invoke:${name}`], undefined, { edgeKinds: new Set(["IPC"]) });
    expect(impact.dependents.filter(({ id }) => id.startsWith("function:renderer.ts#")).map(({ id }) => id))
      .toEqual([`function:renderer.ts#${name}`]);
    expect(impact.dependents).toContainEqual(expect.objectContaining({ id: "file:preload.ts" }));
  }
});

test("keeps test event publications out of production subscription impact", () => {
  using fixture = createTempDirectory("ipc-test-events");
  const config = writeTypeScriptProject(fixture.path, {
    compilerOptions, files: ["main.ts", "preload.ts", "simulation.e2e.ts"],
  }, {
    ...electron,
    "main.ts": [
      'import type { WebContents } from "electron";',
      'export function publish(contents: WebContents) { contents.send("progress"); }',
    ].join("\n"),
    "preload.ts": [
      'import { ipcRenderer } from "electron";',
      'export function listen() { ipcRenderer.on("progress", () => {}); }',
    ].join("\n"),
    "simulation.e2e.ts": [
      'import { ipcRenderer, type WebContents } from "electron";',
      'export function simulate(contents: WebContents) { contents.send("progress"); }',
      'export function observe() { ipcRenderer.on("progress", () => {}); }',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  const ipcImpact = (target: string) => findDependents(graph, [target], undefined, { edgeKinds: new Set(["IPC"]) })
    .dependents.map(({ id }) => id);
  expect(ipcImpact("function:main.ts#publish")).toEqual(["ipc-channel:event:progress", "function:preload.ts#listen"]);
  expect(ipcImpact("function:simulation.e2e.ts#simulate"))
    .toEqual(["ipc-channel:test:event:progress", "function:simulation.e2e.ts#observe"]);
});

test("only runtime runner imports put Electron events in test scope", () => {
  using fixture = createTempDirectory("ipc-runner-imports");
  const publish = 'import type { WebContents } from "electron"; export function publish(c: WebContents) { c.send("sync"); }';
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    ...electron,
    "node_modules/vitest/package.json": '{"name":"vitest","types":"./index.d.ts"}',
    "node_modules/vitest/index.d.ts": "export type Options = {}; export function test(): void;",
    "types.ts": 'import type { Options } from "vitest"; ' + publish,
    "inline.ts": 'import { type Options } from "vitest"; ' + publish,
    "mixed.ts": 'import { test, type Options } from "vitest"; ' + publish,
    "side.ts": 'import "vitest"; ' + publish,
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  for (const file of ["types", "inline", "mixed", "side"]) {
    const runner = graph.outgoing.get(`file:${file}.ts`)?.find(edge => edge.to === "package:vitest");
    const typeOnly = file === "types" || file === "inline";
    expect(runner?.evidence[0].import?.kind).toBe(typeOnly ? "type-only" : file === "side" ? "side-effect" : "runtime");
    const channels = graph.incoming.get(`function:${file}.ts#publish`)?.map(edge => edge.from);
    expect(channels).toEqual([typeOnly ? "ipc-channel:event:sync" : "ipc-channel:test:event:sync"]);
  }
});

test("isolates event publications in a Vitest setup file without treating hooks as tests", () => {
  using fixture = createTempDirectory("ipc-setup");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions }, {
    ...electron,
    "node_modules/vitest/package.json": '{"name":"vitest","types":"./index.d.ts"}',
    "node_modules/vitest/index.d.ts": "export declare function beforeEach(run: () => void): void;",
    "setup.ts": [
      'import { beforeEach } from "vitest";',
      'import type { WebContents } from "electron";',
      "declare const contents: WebContents;",
      'function simulate() { contents.send("progress"); }',
      "beforeEach(() => simulate());",
    ].join("\n"),
    "preload.ts": [
      'import { ipcRenderer } from "electron";',
      'export function listen() { ipcRenderer.on("progress", () => {}); }',
    ].join("\n"),
  });

  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.edges.filter(edge => edge.kind === "TESTS")).toEqual([]);
  const impact = findDependents(graph, ["function:setup.ts#simulate"], undefined, { edgeKinds: new Set(["IPC"]) });
  expect(impact.dependents.map(({ id }) => id)).toEqual(["ipc-channel:test:event:progress"]);
});

test("relocates repeated MDX handlers with escaped file and channel names", () => {
  using fixture = createTempDirectory("ipc-mdx");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions, files: ["entry.ts"] }, {
    ...electron,
    "entry.ts": "export {};",
    "doc#1.mdx": [
      'import { ipcMain } from "electron"',
      "",
      'export const handlers = [ipcMain.handle("a#%", () => 1), ipcMain.handle("a#%", () => 2)]',
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config);
  const first = "ipc-handler:doc%231.mdx#invoke:a%23%25";
  const ids = [first, first + "#2"];
  expect(graph.nodes.filter(node => node.kind === "ipc-handler").map(node => node.id)).toEqual(ids);
  expect(graph.edges.filter(edge => edge.from === "ipc-channel:invoke:a%23%25").map(edge => edge.to)).toEqual(ids);
});
