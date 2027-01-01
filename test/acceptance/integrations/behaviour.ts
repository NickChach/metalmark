import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { CallsReport, GraphReport } from "../../../src/reporting.ts";
import { mapperConfig, output } from "../content-mappers/mapping-project.ts";
import { id, optIn, panel, project, report } from "../content-mappers/project.ts";
import { observe } from "./fixtures.ts";

for (const name of ["typescript", "mdx", "vue", "electron", "mixed"] as const) {
  test(name + " preserves graph and calls reports", () => {
    const expected = readFileSync(new URL("./expected/" + name + ".json", import.meta.url), "utf8");
    assert.deepEqual(observe(name), JSON.parse(expected));
  });
}

test("only exact authored IPC registrations own calls in source order", () => {
  const first = 'ipcMain.on("sync", () => price(1))';
  const second = 'ipcMain.on("sync", () => price(2))';
  const document = [first, second, "price(3)"].join("\n");
  const prefix = 'import { ipcMain } from "electron"\nimport { price } from "./money"\n';
  const registration = (original: string) => output(document, prefix, { original });
  // Only the call in the generated listener has an authored span.
  const generated = output(document, prefix + 'ipcMain.on("sync", () => ', { original: "price(3)" }, ")");
  using fixture = project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: {
      ...registration(second), supplemental: [generated, registration(first), registration(second)],
    } }),
    "node_modules/electron/index.d.ts": "export const ipcMain: { on(channel: string, fn: () => void): void }",
  });
  const graph = report<GraphReport>(fixture.dir, "-graph", optIn);
  const calls = report<CallsReport>(fixture.dir, "-calls", optIn);
  const handler = "ipc-handler:" + panel + "#send:sync";
  assert.deepEqual(graph.nodes.filter(node => node.kind === "ipc-handler"), [
    { id: handler, kind: "ipc-handler", name: "sync", file: panel, line: 1, column: 12 },
    { id: handler + "#2", kind: "ipc-handler", name: "sync", file: panel, line: 2, column: 12 },
  ]);
  const expected = [handler, handler + "#2", "file:" + panel].map((callerId, index) => ({
    callerId, calleeId: id, file: panel, line: index + 1, column: index === 2 ? 1 : 26,
  }));
  assert.deepEqual([...calls.calls].sort((a, b) => a.line - b.line), expected);
  const sites = graph.edges.filter(edge => edge.kind === "CALLS").flatMap(edge =>
    edge.evidence.map(({ file, line, column }) => ({ callerId: edge.from, calleeId: edge.to, file, line, column })));
  assert.deepEqual(sites.sort((a, b) => a.line - b.line), expected);
});
