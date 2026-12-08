import assert from "node:assert/strict";
import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import type { ImpactReport, PerTargetImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("impact follows function values in fallbacks and destructuring defaults", () => {
  using fixture = createTempDirectory("cli-function-defaults");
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
  writeTypeScriptProject(fixture.path, '{"compilerOptions":{"strict":true},"files":["app.ts"]}', {
    "pricing.ts": "export function price() { return 1; }",
    "barrel.ts": 'export { price as quote } from "./pricing";',
    "app.ts": source.join("\n"),
  });

  const price = "function:pricing.ts#price";
  const report = runProjectCommand<ImpactReport>(fixture.path, "impact", ["--symbol", price]);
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

test("impact traces qualified type queries, parameter defaults, and destructuring assignments", () => {
  using fixture = createTempDirectory("cli-dependency-targets");
  writeTypeScriptProject(fixture.path, '{"compilerOptions":{"strict":true},"files":["app.ts"]}', {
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
  const report = runProjectCommand<PerTargetImpactReport>(fixture.path, "impact", [
    "--per-target", ...targets.flatMap(id => ["--symbol", id]),
  ]);
  const dependents = (target: string) => {
    const result = report.byTarget.find(({ targetId }) => targetId === target);
    assert(result, `Missing impact report for ${target}`);
    return result.dependents;
  };
  const edge = (from: string, kind: string, to: string, line: number) => ({
    from, kind, to, evidence: [{ file: "app.ts", line }],
  });

  expect(report.diagnostics).toBeUndefined();
  const retryChecks = [
    ["variable:app.ts#retryBudget", "type-alias:app.ts#Retries", 4, 2],
    ["variable:app.ts#inlineBudget", "type-alias:app.ts#InlineRetries", 5, 3],
  ] as const;
  for (const [consumer, alias, consumerLine, aliasLine] of retryChecks) {
    expect(dependents(retries).find(({ id }) => id === consumer)).toMatchObject({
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
  expect(dependents(amount)[1].path?.[0]?.parallelEdges).toMatchObject([edge(total, "WRITES", amount, 13)]);
});
