import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import type { PerTargetImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("impact follows constructor, class field, and anonymous default function calls", () => {
  using fixture = createTempDirectory("cli-calls");
  writeTypeScriptProject(fixture.path, '{"files":["app.ts"]}', {
    "service.ts": [
      "export function helper(): number { return 1; }",
      "export class Service {",
      "  field = helper();",
      "  constructor(value = helper()) { helper(); }",
      "}",
      "export default function (): number { return helper(); }",
    ].join("\n"),
    "app.ts": [
      'import run, * as services from "./service";',
      "export function create(): unknown { return new services.Service(); }",
      "export function useDefault(): number { return run(); }",
    ].join("\n"),
  });

  const helper = "function:service.ts#helper";
  const service = "class:service.ts#Service";
  const report = runProjectCommand<PerTargetImpactReport>(fixture.path, "impact", [
    "--symbol", helper, "--symbol", service, "--edge-kind", "CALLS", "--per-target",
  ]);
  expect(report.byTarget).toMatchObject([
    { targetId: service, dependents: [
      { id: "function:app.ts#create", targetId: service, distance: 1 },
    ] },
    { targetId: helper, dependents: [
      { id: "function:service.ts#default", targetId: helper, distance: 1 },
      { id: "property:service.ts#Service%23field", targetId: helper, distance: 1 },
      {
        id: "function:app.ts#create", targetId: helper, distance: 2,
        path: [
          { kind: "CALLS", to: service },
          {
            kind: "CALLS", from: service, to: helper,
            evidence: [
              { file: "service.ts", line: 3, column: 11 },
              { file: "service.ts", line: 4, column: 23 },
              { file: "service.ts", line: 4, column: 35 },
            ],
          },
        ],
      },
      { id: "function:app.ts#useDefault", targetId: helper, distance: 2 },
    ] },
  ]);
});

test("impact traces destructured functions, static class receivers, and enum initializers", () => {
  using fixture = createTempDirectory("cli-value-paths");
  writeTypeScriptProject(fixture.path, '{"compilerOptions":{"strict":true},"files":["app.ts"]}', {
    "pricing.ts": [
      "export function price() { return 1; }",
      "export function tax() { return 2; }",
      "export class Pricing { static base() { return 10; } }",
    ].join("\n"),
    "state.ts": [
      "export function code() { return 200; }",
      "export enum Status { Ready = code() }",
    ].join("\n"),
    "app.ts": [
      'import * as pricing from "./pricing";',
      'import { Pricing as Rates } from "./pricing";',
      'import { Status } from "./state";',
      'const { ["price"]: quote, tax } = pricing;',
      "export function checkout() { return quote(); }",
      "export function surcharge() { return tax(); }",
      'export function minimum() { return Rates.base() + pricing.Pricing["base"](); }',
      "export function isReady(n: number) { return n === Status.Ready; }",
    ].join("\n"),
  });

  const price = "function:pricing.ts#price";
  const code = "function:state.ts#code";
  const pricing = "class:pricing.ts#Pricing";
  const base = "method:pricing.ts#Pricing.base";
  const quote = "variable:app.ts#quote";
  const status = "enum:state.ts#Status";
  const ready = "enum-member:state.ts#Status.Ready";
  const report = runProjectCommand<PerTargetImpactReport>(fixture.path, "impact", [
    "--per-target", ...[price, code, pricing, base].flatMap(id => ["--symbol", id]),
  ]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.byTarget).toMatchObject([
    { targetId: pricing, dependents: [{
      id: "function:app.ts#minimum", distance: 1,
      path: [{
        kind: "READS", to: pricing,
        evidence: [{ file: "app.ts", line: 7, column: 36 }, { file: "app.ts", line: 7, column: 59 }],
      }],
    }] },
    { targetId: price, dependents: [
      {
        id: quote, distance: 1,
        path: [{ kind: "REFERENCES", to: price, evidence: [{ file: "app.ts", line: 4, column: 10 }] }],
      },
      { id: "function:app.ts#checkout", distance: 2, path: [{ kind: "CALLS", to: quote }, { kind: "REFERENCES", to: price }] },
    ] },
    { targetId: code, dependents: [
      { id: ready, distance: 1, path: [{ kind: "CALLS", to: code, evidence: [{ file: "state.ts", line: 2, column: 30 }] }] },
      { id: status, distance: 1, path: [{ kind: "CALLS", to: code, evidence: [{ file: "state.ts", line: 2, column: 30 }] }] },
      { id: "function:app.ts#isReady", distance: 2, path: [{ kind: "READS", to: ready }, { kind: "CALLS", to: code }] },
    ] },
    { targetId: base, dependents: [
      { id: "function:app.ts#minimum", distance: 1, path: [{ kind: "CALLS", to: base }] },
    ] },
  ]);
});
