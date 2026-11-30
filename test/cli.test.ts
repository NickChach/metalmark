import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { writeFixtureFiles } from "./fixtures/write-fixture-files.ts";

async function runProjectCommand(directory: string, command: string, args: string[] = [], status = 0) {
  const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const outputPath = join(directory, "cli-output.json");
  await using outputFile = await open(outputPath, "w");
  const result = spawnSync(process.execPath, [cliPath, command, "--project", "tsconfig.json", ...args], {
    cwd: directory,
    stdio: ["ignore", outputFile.fd, outputFile.fd],
    timeout: 10_000,
  });

  const output = readFileSync(outputPath, "utf8");
  expect(result.error).toBeUndefined();
  expect(result.status, output).toBe(status);
  return JSON.parse(output);
}

test("impact --per-target prints a JSON report for each requested symbol", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["store.ts"] }');
  writeFileSync(join(fixture.path, "store.ts"), [
    "function price() {}",
    "function tax() {}",
    "function checkout() { price(); tax(); }",
    "function invoice() { tax(); }",
  ].join("\n"));

  const price = "function:store.ts#price";
  const tax = "function:store.ts#tax";
  const checkout = "function:store.ts#checkout";
  const invoice = "function:store.ts#invoice";
  const report = await runProjectCommand(fixture.path, "impact", [
    "--symbol", tax, "--symbol", price, "--per-target", "--no-paths",
  ]);

  expect(report).toEqual({
    configPath,
    targetIds: [price, tax],
    byTarget: [
      { targetId: price, dependents: [{ id: checkout, distance: 1, targetId: price }] },
      { targetId: tax, dependents: [
        { id: checkout, distance: 1, targetId: tax },
        { id: invoice, distance: 1, targetId: tax },
      ] },
    ],
  });
});

test("impact follows constructor, class field, and anonymous default function calls", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-calls-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"files":["app.ts"]}',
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
  const report = await runProjectCommand(fixture.path, "impact", [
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

test("impact reports reads of enum members through an imported alias", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-enum-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"files":["app.ts"]}',
    "state.ts": "export enum Status { Ready, End }",
    "app.ts": [
      'import { Status as Stage } from "./state";',
      'export function active(): boolean { return Stage.Ready === Stage["End"]; }',
    ].join("\n"),
  });
  const target = "enum-member:state.ts#Status.Ready";
  const report = await runProjectCommand(fixture.path, "impact", ["--symbol", target, "--edge-kind", "READS"]);
  expect(report.dependents).toEqual([{
    id: "function:app.ts#active", targetId: target, distance: 1,
    path: [{
      from: "function:app.ts#active", to: target, kind: "READS",
      evidence: [{ file: "app.ts", line: 2, column: 50 }],
    }],
  }]);
});

test.each([
  {
    target: "interface:app.ts#Payload",
    through: "method:app.ts#Service.process",
    consumer: "function:app.ts#invoke",
    kinds: ["CALLS", "TYPE_DEPENDS_ON"],
    lines: [4, 3],
  },
  {
    target: "variable:model.ts#defaultRate",
    through: "property:app.ts#Tax.rate",
    consumer: "function:app.ts#charge",
    kinds: ["READS", "READS"],
    lines: [6, 5],
  },
  {
    target: "function:model.ts#price",
    through: "type-alias:app.ts#PriceInput",
    consumer: "function:app.ts#usePriceInput",
    kinds: ["TYPE_DEPENDS_ON", "TYPE_DEPENDS_ON"],
    lines: [8, 7],
  },
  {
    target: "function:model.ts#price",
    through: "type-alias:app.ts#InlinePriceInput",
    consumer: "function:app.ts#useInlinePriceInput",
    kinds: ["TYPE_DEPENDS_ON", "TYPE_DEPENDS_ON"],
    lines: [10, 9],
  },
])("impact traces $target to $consumer", async ({ target, through, consumer, kinds, lines }) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-transitive-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"compilerOptions":{"strict":true},"files":["app.ts"]}',
    "model.ts": [
      "export const defaultRate = 2;",
      "export function price(n: number): number { return n; }",
    ].join("\n"),
    "app.ts": [
      'import { defaultRate, price as quote } from "./model";',
      "export interface Payload { text: string }",
      "export class Service { static process(payload: Payload): string { return payload.text; } }",
      'export function invoke() { return Service.process({ text: "ok" }); }',
      "export class Tax { static rate = defaultRate; }",
      "export function charge(): number { return Tax.rate; }",
      "type PriceInput = Parameters<typeof quote>[0];",
      "export function usePriceInput(n: PriceInput): number { return n; }",
      'type InlinePriceInput = Parameters<typeof import("./model").price>[0];',
      "export function useInlinePriceInput(n: InlinePriceInput): number { return n; }",
    ].join("\n"),
  });

  const report = await runProjectCommand(fixture.path, "impact", ["--symbol", target]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.dependents.find(({ id }: { id: string }) => id === consumer)).toMatchObject({
    id: consumer,
    targetId: target,
    distance: 2,
    path: [
      { from: consumer, to: through, kind: kinds[0], evidence: [{ file: "app.ts", line: lines[0] }] },
      { from: through, to: target, kind: kinds[1], evidence: [{ file: "app.ts", line: lines[1] }] },
    ],
  });
});

test("impact includes syntax and unresolved import errors in a partial report", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-diagnostics-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"files":["app.ts"]}',
    "app.ts": [
      'import { missing } from "./missing";',
      "export function run() { return missing(); }",
      "export const broken = ;",
    ].join("\n"),
  });
  const target = "function:app.ts#run";
  const report = await runProjectCommand(fixture.path, "impact", ["--symbol", target]);
  expect(report).toMatchObject({ targetIds: [target], dependents: [] });
  expect(report.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "TS1109", severity: "error", file: "app.ts", line: 3, column: 23 }),
    expect.objectContaining({ code: "TS2307", severity: "error", file: "app.ts", line: 1, column: 25 }),
  ]));
});

test("solution config reports why the graph is empty and why impact cannot resolve a target", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-solution-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"files":[],"references":[{"path":"./app"}]}',
    "app/tsconfig.json": '{"files":["app.ts"],"compilerOptions":{"composite":true}}',
    "app/app.ts": "export function run() {}",
  });
  const graph = await runProjectCommand(fixture.path, "graph");
  expect(graph).toMatchObject({
    nodes: [], edges: [],
    diagnostics: [{ code: "SOLUTION_CONFIG", severity: "warning", projectReferences: ["app"] }],
  });

  const symbolId = "function:app.ts#run";
  const report = await runProjectCommand(fixture.path, "impact", ["--symbol", symbolId], 1);
  expect(report).toMatchObject({ diagnostics: graph.diagnostics, error: { code: "UNKNOWN_SYMBOL_ID", symbolId } });
});
