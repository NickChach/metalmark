import assert from "node:assert/strict";
import type { buildTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import type { findDependents } from "../../../src/graph/dependency-traversal.ts";
import type { ProjectDiagnostic } from "../../../src/project/typescript-project-diagnostics.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

type Impact = ReturnType<typeof findDependents> & { diagnostics?: ProjectDiagnostic[] };

function electronFixture(cli: string, directory: string, files: Readonly<Record<string, string>>) {
  const config = writeTypeScriptProject(directory, {
    compilerOptions: { strict: true, types: [], module: "nodenext", target: "es2022" },
  }, {
    "node_modules/electron/package.json": '{"name":"electron","types":"index.d.ts"}',
    "node_modules/electron/index.d.ts": [
      "export const ipcMain: { handle(channel: string, listener: () => number): void };",
      "export const ipcRenderer: { invoke(channel: string): Promise<unknown> };",
      "export const contextBridge: { exposeInMainWorld(name: string, api: unknown): void };",
    ].join("\n"),
    ...files,
  });
  return function report<T extends { diagnostics?: ProjectDiagnostic[] }>(command: string, ...args: string[]): T {
    const result = runCli(cli, directory, [command, "--project", config, ...args], 30_000);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const parsed: T = JSON.parse(result.stdout);
    assert.deepEqual(parsed.diagnostics ?? [], []);
    return parsed;
  };
}

export function electronCases(cli: string) {
  return [
    {
      name: "graph.ipc-member-callback",
      run() {
        using fixture = createTempDirectory("acceptance-ipc-member");
        const source = [
          'import { ipcMain } from "electron";',
          'function load() { return 1; }',
          'const handlers = { list() { return load(); }, save: () => load() };',
          'const other = { list() { return 2; } };',
          'ipcMain.handle("items:list", handlers.list);',
          'ipcMain.handle("items:save", handlers[("save" as const)]);',
          'ipcMain.handle("control", other.list);',
          'export function register(key: "list" | "save", receiver: typeof handlers | typeof other) {',
          '  ipcMain.handle("dynamic", handlers[key]);',
          '  ipcMain.handle("ambiguous", receiver.list);',
          '}',
        ];
        const report = electronFixture(cli, fixture.path, {
          "main.ts": source.join("\n"),
          "preload.ts": [
            'import { contextBridge, ipcRenderer } from "electron";',
            'contextBridge.exposeInMainWorld("items", { list: () => ipcRenderer.invoke("items:list") });',
            'contextBridge.exposeInMainWorld("other", { list: () => ipcRenderer.invoke("control") });',
          ].join("\n"),
          "renderer.ts": [
            'declare global { interface Window { items: { list(): Promise<unknown> }; other: { list(): Promise<unknown> } } }',
            'export function render() { return window.items.list(); }',
            'export function unrelated() { return window.other.list(); }',
          ].join("\n"),
        });
        const graph = report<ReturnType<typeof buildTypeScriptGraph>>("graph");
        const handler = "ipc-handler:main.ts#invoke:items:list";
        const method = "method:main.ts#handlers.list";
        assert.deepEqual(graph.edges.filter(edge => edge.from === handler), [{
          from: handler, to: method, kind: "IPC", evidence: [{
            file: "main.ts", line: 5, column: source[4].indexOf('"items:list"') + 1,
            ipc: { channel: "items:list", role: "handle" },
          }],
        }]);
        for (const channel of ["dynamic", "ambiguous"]) {
          assert.deepEqual(graph.edges.filter(edge => edge.from === `ipc-handler:main.ts#invoke:${channel}`), []);
        }
        const { dependents } = report<Impact>("impact", "--symbol", "function:main.ts#load",
          "--edge-kind", "CALLS", "--edge-kind", "IPC");
        assert.deepEqual(dependents.filter(({ id }) => id.startsWith("ipc-channel:")).map(({ id }) => id).sort(),
          ["ipc-channel:invoke:items:list", "ipc-channel:invoke:items:save"]);
        assert.deepEqual(dependents.filter(({ id }) => id.startsWith("function:renderer.ts#")).map(({ id, distance }) =>
          [id, distance]), [["function:renderer.ts#render", 5]]);
      },
    },
    {
      name: "graph.ipc-bridge-reads",
      run() {
        using fixture = createTempDirectory("acceptance-ipc-reads");
        const renderer = [
          'declare global { interface Window { api: number; other: number; legacy: number } var api: number; }',
          'export const { api: selected, other } = window;',
          'export const { [("api" as const)]: global } = globalThis;',
          'export function assigned() { let n; ({ api: n } = window); return n; }',
          'export function bracket() { return window["api"]; }',
          'export function increment() { return window.api++; }',
          'export function overwrite() { window.api = 0; }',
          'export function replace() { ({ other: window.api } = window); }',
          'export function shadow(window: { api: number }) { const { api } = window; return api; }',
          'export function dynamic(key: "api") { const { [key]: n } = window; return n; }',
          'export function unmatched() { const { legacy } = window; return legacy; }',
          'export function defaults({ api } = window) { return api; }',
        ];
        const report = electronFixture(cli, fixture.path, {
          "preload.ts": 'import { contextBridge } from "electron";\ncontextBridge.exposeInMainWorld("api", 0);',
          "renderer.ts": renderer.join("\n"),
        });
        const api = "ipc-bridge:api";
        function reads(target: string) {
          const { dependents } = report<Impact>("impact", "--symbol", target, "--edge-kind", "IPC", "--max-depth", "1");
          return dependents.map(({ id, path }) => {
            assert.ok(path?.length);
            return [id, path[0].evidence];
          });
        }
        function evidence(name: string, line: number, token: string) {
          return [{
            file: "renderer.ts", line, column: renderer[line - 1].indexOf(token) + 1,
            bridge: { name, role: "access" },
          }];
        }
        assert.deepEqual(reads(api), [
          ["function:renderer.ts#assigned", evidence("api", 4, "api:")],
          ["function:renderer.ts#bracket", evidence("api", 5, '"api"')],
          ["function:renderer.ts#defaults", evidence("api", 12, "api")],
          ["function:renderer.ts#increment", evidence("api", 6, "api")],
          ["variable:renderer.ts#global", evidence("api", 3, '"api"')],
          ["variable:renderer.ts#selected", evidence("api", 2, "api")],
        ]);
        assert.deepEqual(reads("ipc-bridge:legacy"), [["function:renderer.ts#unmatched", evidence("legacy", 11, "legacy")]]);
      },
    },
  ];
}
