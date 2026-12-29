import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";
import type { PerTargetImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";

test("impact traces stored object members, method values, awaited imports and conditional JSX", () => {
  using fixture = createTempDirectory("cli-impact-stored-members");
  writeTypeScriptProject(fixture.path, {
    compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", jsx: "preserve", types: [] },
  }, {
    "lib.ts": [
      "export function price() { return 1; }",
      "export function tax() { return 2; }",
      "export function fee() { return 3; }",
      "export class Formatter {",
      "  static pad(n: number) { return String(n); }",
      "  print(n: number) { return String(n); }",
      "}",
      "export function Footer() { return null; }",
    ].join("\n"),
    "app.tsx": [
      'import { price, tax, Formatter, Footer } from "./lib";',
      "const api = ({ run(value = tax()) { return price() + value; }, charge: () => price() });",
      "export const total = api.run() + api.charge();",
      "export const padded = [1].map(Formatter.pad);",
      "export const formatted = [1].map(new Formatter().print);",
      "export const direct = Formatter.pad(1);",
      'export async function lazy() { const mod = await import("./lib"); return mod["fee"](); }',
      'export async function inline() { return (await import("./lib")).fee(); }',
      'export async function mutable() { let mod = await import("./lib"); return mod.fee(); }',
      'export function receiver(mod: typeof import("./lib")) { return mod.fee(); }',
      "declare function mount(component: unknown): void;",
      "if (Math.random()) { mount(<Footer />); }",
      "const nested = { service: { run() { return price(); } } };",
    ].join("\n"),
  });

  const expected = new Map([
    ["function:lib.ts#price", [
      ["method:app.tsx#api.run", "CALLS", 2], ["property:app.tsx#api.charge", "CALLS", 2],
      ["variable:app.tsx#api", "CALLS", 2], ["variable:app.tsx#api", "CALLS", 2],
    ]],
    ["function:lib.ts#tax", [["method:app.tsx#api.run", "CALLS", 2], ["variable:app.tsx#api", "CALLS", 2]]],
    ["method:lib.ts#Formatter.pad", [["variable:app.tsx#direct", "CALLS", 6], ["variable:app.tsx#padded", "REFERENCES", 4]]],
    ["method:lib.ts#Formatter%23print", [["variable:app.tsx#formatted", "REFERENCES", 5]]],
    ["function:lib.ts#fee", [["function:app.tsx#inline", "CALLS", 8], ["function:app.tsx#lazy", "CALLS", 7]]],
    ["function:lib.ts#Footer", [["file:app.tsx", "RENDERS", 12]]],
  ]);
  const report = runProjectCommand<PerTargetImpactReport>(fixture.path, "impact", [
    "--per-target", "--max-depth", "1",
    ...["CALLS", "REFERENCES", "RENDERS"].flatMap(kind => ["--edge-kind", kind]),
    ...Array.from(expected.keys()).flatMap(id => ["--symbol", id]),
  ]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.byTarget.map(({ targetId }) => targetId).sort()).toEqual([...expected.keys()].sort());
  for (const { targetId, dependents } of report.byTarget) {
    expect(dependents.flatMap(({ id, path }) => (path ?? []).flatMap(edge =>
      edge.evidence.map(({ line }) => [id, edge.kind, line]))))
      .toEqual(expected.get(targetId));
  }

  type CallsReport = {
    calls: { callerId: string; calleeId: string; file: string; line: number; column: number }[];
    unresolvedCalls?: { file: string; line: number; column: number; reason: string }[];
  };
  const calls = runProjectCommand<CallsReport>(fixture.path, "calls", ["--include-unresolved"]);
  expect(calls.calls.filter(({ calleeId }) => calleeId === "method:app.tsx#api.run")).toEqual([{
    callerId: "variable:app.tsx#total", calleeId: "method:app.tsx#api.run", file: "app.tsx", line: 3, column: 22,
  }]);
  const site = (line: number, reason: string) => expect.objectContaining({ file: "app.tsx", line, reason });
  expect(calls.unresolvedCalls).toEqual(expect.arrayContaining([
    site(9, "no-local-target"), site(10, "no-local-target"), site(13, "unsupported-scope"),
  ]));
  expect(calls.unresolvedCalls).not.toEqual(expect.arrayContaining([site(7, "no-local-target")]));
  expect(runProjectCommand<CallsReport>(fixture.path, "calls").unresolvedCalls).toBeUndefined();
}, 15_000);
