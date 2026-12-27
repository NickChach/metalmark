import { expect, test } from "vitest";
import type { buildTypeScriptGraph } from "../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";
import { runProjectCommand } from "./project-cli.ts";

test("follows desktop startup, mapped members, callback properties and error checks", () => {
  using fixture = createTempDirectory("desktop-dependencies");
  writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, target: "ES2022", module: "Node16", types: [] },
    files: ["entry.ts", "env.d.ts"],
  }, {
    "store.ts": [
      "export class Store { rename(name: string) {} }",
      "export class OtherStore { rename(name: string) {} }",
      "export class DesktopError extends Error {}",
      "export interface Transport { getState(): unknown }",
    ].join("\n"),
    "env.d.ts": [
      'import type { Transport } from "./store";',
      "declare global { interface Window { pdfSearch: Transport } }",
    ].join("\n"),
    "entry.ts": [
      'import { Store, OtherStore, DesktopError } from "./store";',
      "type Registry = Pick<Store, 'rename'>;",
      "class Session {",
      "  constructor(private registry: Registry | null, private publish: () => void) {}",
      "  rename(name: string) { this.registry?.rename(name); this.publish(); }",
      "}",
      "function dispatch(store: Registry | Pick<OtherStore, 'rename'>) { store.rename('other'); }",
      "function save() {}",
      "function useSettings(error: unknown) {",
      "  function toggle() { save(); }",
      "  return { toggle, cancelled: error instanceof DesktopError };",
      "}",
      "Promise.resolve().then(() => {",
      "  useSettings(null);",
      "  new Session(new Store(), () => {}).rename('desktop');",
      "});",
    ].join("\n"),
  });

  const expected = [
    ["method:store.ts#Store%23rename", "method:entry.ts#Session%23rename", "CALLS", "entry.ts", 5, 26],
    ["property:entry.ts#Session%23publish", "method:entry.ts#Session%23rename", "CALLS", "entry.ts", 5, 55],
    ["function:entry.ts#save", "function:entry.ts#useSettings", "CALLS", "entry.ts", 10, 23],
    ["function:entry.ts#useSettings", "file:entry.ts", "CALLS", "entry.ts", 14, 3],
    ["class:store.ts#DesktopError", "function:entry.ts#useSettings", "READS", "entry.ts", 11, 48],
    ["interface:store.ts#Transport", "file:env.d.ts", "TYPE_DEPENDS_ON", "env.d.ts", 2, 48],
  ] as const;
  const report = runProjectCommand<ReturnType<typeof buildTypeScriptGraph>>(fixture.path, "graph");
  expect(report.diagnostics).toBeUndefined();
  for (const [target, owner, kind, file, line, column] of expected) {
    expect(report.edges.filter(edge => edge.to === target && edge.kind === kind)).toEqual([
      { from: owner, kind, to: target, evidence: [{ file, line, column }] },
      ...(target === "function:entry.ts#save" ? [
        { from: owner + "::toggle", kind, to: target, evidence: [{ file, line, column }] },
      ] : []),
    ]);
  }
});
