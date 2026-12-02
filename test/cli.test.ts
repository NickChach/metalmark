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

test("impact filters edge kinds and stops at the requested depth", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-impact-filters-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"files":["store.ts"]}',
    "store.ts": [
      "function price() {}",
      "function checkout() { price(); }",
      "function invoice() { checkout(); }",
      "const saved = price;",
    ].join("\n"),
  });

  const price = "function:store.ts#price";
  const checkout = "function:store.ts#checkout";
  const report = await runProjectCommand(fixture.path, "impact", [
    "--symbol", price, "--edge-kind", "CALLS", "--max-depth", "1",
  ]);
  expect(report).toEqual({
    configPath: join(fixture.path, "tsconfig.json"),
    edgeKinds: ["CALLS"],
    targetIds: [price],
    dependents: [{
      id: checkout, targetId: price, distance: 1,
      path: [{
        from: checkout, to: price, kind: "CALLS",
        evidence: [{ file: "store.ts", line: 2, column: 23 }],
      }],
    }],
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

test("impact traces destructured functions, static class receivers, and enum initializers", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-value-paths-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"compilerOptions":{"strict":true},"files":["app.ts"]}',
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
  const report = await runProjectCommand(fixture.path, "impact", [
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

test("impact follows function values in fallbacks and destructuring defaults", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-function-defaults-"));
  const source = [
    'import { price, price as renamed } from "./pricing";',
    'import * as pricing from "./pricing";',
    'import { quote } from "./barrel";',
    "type Fn = () => number;",
    "interface Options { fn?: Fn }",
    "declare const maybe: Fn | undefined;",
    "function other() { return 2; }",
  ];
  const expectedReferences: [id: string, line: number, column: number][] = [];
  const forms = ["price", "renamed", "pricing.price", 'pricing["price"]', "quote", "(renamed)"];
  for (const [index, form] of forms.entries()) {
    const uses = [
      [`variable:app.ts#nullish${index}`, `const nullish${index} = maybe ?? `, ";"],
      [`variable:app.ts#logical${index}`, `const logical${index} = maybe || `, ";"],
      [`function:app.ts#object${index}`, `function object${index}({ fn = `, " }: Options) { return fn(); }"],
      [`function:app.ts#array${index}`, `function array${index}([fn = `, "]: [Fn?]) { return fn(); }"],
    ];
    for (const [id, prefix, suffix] of uses) {
      expectedReferences.push([id, source.length + 1, prefix.length + (form.startsWith("(") ? 2 : 1)]);
      source.push(prefix + form + suffix);
    }
  }
  const extraUses = [
    ["variable:app.ts#left", "const left = (", "renamed", " as Fn | undefined) ?? other;"],
    ["function:app.ts#assign", "function assign(options: Options) { let fn = other; ({ fn = ", "pricing.price",
      " } = options); return fn(); }"],
  ];
  for (const [id, prefix, form, suffix] of extraUses) {
    expectedReferences.push([id, source.length + 1, prefix.length + 1]);
    source.push(prefix + form + suffix);
  }
  source.push(
    "function checkout() { return nullish0(); }",
    "function shadow(price: Fn, options: Options) { const { fn = price } = options; return (maybe || price)(); }",
  );
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"compilerOptions":{"strict":true},"files":["app.ts"]}',
    "pricing.ts": "export function price() { return 1; }",
    "barrel.ts": 'export { price as quote } from "./pricing";',
    "app.ts": source.join("\n"),
  });

  const price = "function:pricing.ts#price";
  const report = await runProjectCommand(fixture.path, "impact", ["--symbol", price]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.dependents).toHaveLength(expectedReferences.length + 1);
  expect(report.dependents).toEqual(expect.arrayContaining([
    ...expectedReferences.map(([id, line, column]) => ({
      id, targetId: price, distance: 1,
      path: [{ kind: "REFERENCES", from: id, to: price, evidence: [{ file: "app.ts", line, column }] }],
    })),
    expect.objectContaining({
      id: "function:app.ts#checkout", distance: 2,
      path: [
        expect.objectContaining({ kind: "CALLS", to: "variable:app.ts#nullish0" }),
        expect.objectContaining({ kind: "REFERENCES", to: price }),
      ],
    }),
  ]));
});

test.each([
  {
    target: "interface:app.ts#Payload",
    through: "class:app.ts#Service",
    consumer: "function:app.ts#invoke",
    kinds: ["READS", "TYPE_DEPENDS_ON"],
    lines: [4, 3],
  },
  {
    target: "variable:model.ts#defaultRate",
    through: "class:app.ts#Tax",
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

test("impact traces qualified type queries, parameter defaults, and destructuring assignments", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-dependency-targets-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": '{"compilerOptions":{"strict":true},"files":["app.ts"]}',
    "model.ts": [
      "export const settings = { retries: 3 };",
      "export function price(n: number): number { return n; }",
    ].join("\n"),
    "app.ts": [
      'import { settings, price as quote } from "./model";',
      "type Retries = typeof settings.retries;",
      'type InlineRetries = typeof import("./model").settings.retries;',
      "export const retryBudget: Retries = 5;",
      "export const inlineBudget: InlineRetries = 5;",
      "export type Token = string;",
      "export const Token = 42;",
      "type RuntimeToken = typeof Token;",
      "export const token: RuntimeToken = 42;",
      "interface Cart { amount: number }",
      "interface Order { carts: Cart[] }",
      "let amount = 0;",
      "export function total(cart: Cart) { ({ amount } = cart); return amount; }",
      'export function nested(order: Order) { ({ carts: [{ ["amount"]: amount = 1 }] } = order); }',
      "export function checkout(calculate = (quote)): number { return calculate(1); }",
      "export function invoice(): number { return checkout(); }",
      "function copy(amount: number) { return { amount }; }",
    ].join("\n"),
  });

  const retries = "property:model.ts#settings.retries";
  const price = "function:model.ts#price";
  const cartAmount = "property:app.ts#Cart%23amount";
  const typeToken = "type-alias:app.ts#Token";
  const valueToken = "variable:app.ts#Token";
  const amount = "variable:app.ts#amount";
  const targets = [retries, price, cartAmount, typeToken, valueToken, amount];
  const report = await runProjectCommand(fixture.path, "impact", [
    "--per-target", ...targets.flatMap(id => ["--symbol", id]),
  ]);
  const dependents = (target: string) => report.byTarget.find(
    ({ targetId }: { targetId: string }) => targetId === target,
  ).dependents;
  const edge = (from: string, kind: string, to: string, line: number) => ({
    from, kind, to, evidence: [{ file: "app.ts", line }],
  });

  expect(report.diagnostics).toBeUndefined();
  const retryChecks = [
    ["variable:app.ts#retryBudget", "type-alias:app.ts#Retries", 4, 2],
    ["variable:app.ts#inlineBudget", "type-alias:app.ts#InlineRetries", 5, 3],
  ] as const;
  for (const [consumer, alias, consumerLine, aliasLine] of retryChecks) {
    expect(dependents(retries).find(({ id }: { id: string }) => id === consumer)).toMatchObject({
      id: consumer, distance: 2,
      path: [
        edge(consumer, "TYPE_DEPENDS_ON", alias, consumerLine),
        edge(alias, "TYPE_DEPENDS_ON", retries, aliasLine),
      ],
    });
  }
  expect(dependents(typeToken)).toEqual([]);
  expect(dependents(valueToken)).toMatchObject([
    { id: "type-alias:app.ts#RuntimeToken", distance: 1 },
    { id: "variable:app.ts#token", distance: 2 },
  ]);

  const checkout = "function:app.ts#checkout";
  const invoice = "function:app.ts#invoice";
  expect(dependents(price)).toMatchObject([
    { id: checkout, distance: 1 },
    { id: invoice, distance: 2, path: [edge(invoice, "CALLS", checkout, 16), edge(checkout, "REFERENCES", price, 15)] },
  ]);

  const nested = "function:app.ts#nested";
  const total = "function:app.ts#total";
  expect(dependents(cartAmount)).toMatchObject([
    { id: nested, distance: 1, path: [edge(nested, "READS", cartAmount, 14)] },
    { id: total, distance: 1, path: [edge(total, "READS", cartAmount, 13)] },
  ]);
  expect(dependents(amount)).toMatchObject([
    { id: nested, distance: 1, path: [edge(nested, "WRITES", amount, 14)] },
    { id: total, distance: 1, path: [edge(total, "READS", amount, 13)] },
  ]);
  expect(dependents(amount)[1].path[0].parallelEdges).toMatchObject([edge(total, "WRITES", amount, 13)]);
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
