import { expect, test } from "vitest";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";
import { checkoutConfig } from "./checkout-config.ts";

test("attributes calls in inline JSX callbacks to the enclosing component and preserves injected props", () => {
  using dir = createTempDirectory("jsx-callbacks");
  const project = writeTypeScriptProject(dir.path, {
    compilerOptions: { strict: true, module: "ESNext", jsx: "preserve", types: [] },
  }, {
    "view.tsx": [
      "declare function Box(props: { press?: (() => void) | false, children?: () => void }): any;",
      "function save() { return 1; }",
      "export function Panel(flag: boolean, prop: () => void) {",
      "  const stored = [() => save()];",
      "  return <>",
      "    <Box press={() => save()} />",
      "    <Box press={flag ? undefined : function () { save(); }} />",
      "    <Box press={flag && ((x = save()) => prop())} />",
      "    <Box>{() => save()}</Box>",
      "    <Box press={() => { const later = [() => save()]; }} />",
      "  </>;",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([[6, 23], [7, 50], [8, 31], [9, 17]].map(([line, column]) => ({
    callerId: "function:view.tsx#Panel", calleeId: "function:view.tsx#save", file: "view.tsx", line, column,
  })));
  expect(result.unresolvedCalls?.map(s => [s.line, s.reason, s.destination])).toEqual([
    [4, "unsupported-scope", "project-local"], [8, "no-local-target", "dynamic"], [10, "unsupported-scope", "project-local"],
  ]);
  expect(result.unresolvedCalls?.[1].evidence?.signature).toEqual({
    origin: "project-local", file: "view.tsx", kind: "FunctionType", line: 3, column: 44,
  });
});

test("visits alternative callback bodies without picking a runtime branch", () => {
  using dir = createTempDirectory("conditional-callbacks");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function save() {}",
      "function cancel() {}",
      "export function use(flag: boolean, accept: (cb: () => void) => void) {",
      "  const selected = flag ? () => save() : function () { cancel(); };",
      "  selected();",
      "  accept(flag ? () => save() : () => cancel());",
      "  const stored = [flag ? () => save() : () => cancel()];",
      "  return flag && (() => save());",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const owner = "function:checkout.ts#use";
  expect(result.calls.map(s => [s.line, s.callerId, s.calleeId])).toEqual([
    [4, owner, "function:checkout.ts#save"], [4, owner, "function:checkout.ts#cancel"],
    [6, owner, "function:checkout.ts#save"], [6, owner, "function:checkout.ts#cancel"],
    [8, owner, "function:checkout.ts#save"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.reason, s.destination])).toEqual([
    [5, "no-local-target", "dynamic"], [6, "no-local-target", "dynamic"],
    [7, "unsupported-scope", "project-local"], [7, "unsupported-scope", "project-local"],
  ]);
});

test("attributes calls in directly default-exported functions to their files", () => {
  using fixture = createTempDirectory("calls-default-expressions");
  const config = writeTypeScriptProject(fixture.path, {
    ...checkoutConfig, files: ["arrow.ts", "expression.ts"],
  }, {
    "helper.ts": "export function helper() { return 1; }",
    "arrow.ts": 'import { helper } from "./helper";\nexport default ((value = helper()) => value + helper());',
    "expression.ts": 'import { helper } from "./helper";\nexport default (function () { return helper(); });',
  });
  const target = "function:helper.ts#helper";
  expect(resolveTypeScriptCalls(config).calls).toEqual([
    { callerId: "function:arrow.ts#<file>::default", calleeId: target, file: "arrow.ts", line: 2, column: 26 },
    { callerId: "function:arrow.ts#<file>::default", calleeId: target, file: "arrow.ts", line: 2, column: 47 },
    { callerId: "file:arrow.ts", calleeId: target, file: "arrow.ts", line: 2, column: 26 },
    { callerId: "file:arrow.ts", calleeId: target, file: "arrow.ts", line: 2, column: 47 },
    { callerId: "function:expression.ts#<file>::default", calleeId: target, file: "expression.ts", line: 2, column: 38 },
    { callerId: "file:expression.ts", calleeId: target, file: "expression.ts", line: 2, column: 38 },
  ]);
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(findDependents(graph, [target]).dependents.map(({ id }) => id))
    .toEqual(["file:arrow.ts", "file:expression.ts", "function:arrow.ts#<file>::default", "function:expression.ts#<file>::default"]);
});

test("tracks local functions and file calls while respecting shadowing and the project boundary", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "node_modules/catalog/index.d.ts": "export declare function lookup(): void;",
    "checkout.ts": [
      'import { lookup } from "catalog";',
      "function price() {}",
      "function checkout() {",
      "  { const price = () => {}; price(); }",
      "  function nested() { price(); }",
      "  const callback = () => price();",
      "  const item = { method() { price(); } };",
      "  class Invoice { total = price(); }",
      "  const indirect = price; indirect();",
      "  lookup(); missing();",
      "  price();",
      "}",
      "function shadow(price: typeof checkout) { price(); }",
      "price();",
    ].join("\n"),
  });

  expect(resolveTypeScriptCalls(configPath)).toEqual({
    configPath,
    diagnostics: [{
      code: "TS2304", severity: "error", message: "Cannot find name 'missing'.",
      file: "checkout.ts", line: 10, column: 13,
    }],
    calls: [
      ["function:checkout.ts#checkout", 4, 29, "variable:checkout.ts#checkout::price"],
      ["function:checkout.ts#checkout", 5, 23],
      ["function:checkout.ts#checkout", 6, 26],
      ["function:checkout.ts#checkout", 9, 27],
      ["function:checkout.ts#checkout", 11, 3],
      ["function:checkout.ts#checkout::nested", 5, 23],
      ["variable:checkout.ts#checkout::callback", 6, 26],
      ["method:checkout.ts#checkout::item.method", 7, 29],
      ["file:checkout.ts", 14, 1],
    ].map(([callerId, line, column, calleeId = "function:checkout.ts#price"]) => ({
      callerId, calleeId,
      file: "checkout.ts",
      line,
      column,
    })),
  });
});

test("attributes calls inside inline callbacks to their enclosing symbols", () => {
  using fixture = createTempDirectory("inline-callbacks");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "pricing.ts": "export function formatAmount(amount: number) { return amount.toFixed(2); }",
    "checkout.ts": [
      'import { formatAmount as format } from "./pricing";',
      "export function formatAll(amounts: number[]) {",
      "  return amounts.map(amount => format(amount));",
      "}",
      "export class Formatter {",
      "  groups(groups: number[][]) {",
      "    return groups.map((function formatGroup(group) {",
      "      return group.map(amount => format(amount));",
      "    }));",
      "  }",
      "}",
      "export const deferred = new Promise(resolve => resolve(format(0)));",
      "export const shadowed = [(n: number) => n].map(format => format(0));",
    ].join("\n"),
  });

  expect(resolveTypeScriptCalls(configPath).calls.map(({ callerId, calleeId, line, column }) => (
    [callerId, calleeId, line, column]
  ))).toEqual([
    ["function:checkout.ts#formatAll", "function:pricing.ts#formatAmount", 3, 32],
    ["method:checkout.ts#Formatter%23groups", "function:pricing.ts#formatAmount", 8, 34],
    ["variable:checkout.ts#deferred", "function:pricing.ts#formatAmount", 12, 56],
  ]);
});

test("visits computed method names and superclass expressions in the outer function", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      'function key() { return "item"; }',
      "function makeBase() { return class {}; }",
      "function nested() {}",
      "export function build() {",
      "  const item = { [key()]() { nested(); } };",
      "  return class extends makeBase() { value = nested(); };",
      "}",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    ["function:checkout.ts#build", "function:checkout.ts#key", 5],
    ["function:checkout.ts#build", "function:checkout.ts#makeBase", 6],
  ]);
});

test("attributes calls in directly returned object members to their enclosing symbols", () => {
  using fixture = createTempDirectory("returned-object-calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      "function key() { return 'total' as const; }",
      "function price() { return 1; }",
      "function build() {",
      "  return ({",
      "    [key()](amount = price()) { return amount + price(); },",
      "    get amount() { return price(); },",
      "    load: (function () { return price(); }),",
      "  }) satisfies object;",
      "}",
      "const concise = () => ({ load: () => price() });",
    ].join("\n"),
  });

  const { calls, diagnostics } = resolveTypeScriptCalls(configPath);
  expect(diagnostics).toBeUndefined();
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    ["function:checkout.ts#build", "function:checkout.ts#key", 5],
    ["function:checkout.ts#build", "function:checkout.ts#price", 5],
    ["function:checkout.ts#build", "function:checkout.ts#price", 5],
    ["function:checkout.ts#build", "function:checkout.ts#price", 6],
    ["function:checkout.ts#build", "function:checkout.ts#price", 7],
    ["variable:checkout.ts#concise", "function:checkout.ts#price", 10],
    ["property:checkout.ts#build::<return>.load", "function:checkout.ts#price", 7],
    ["property:checkout.ts#concise::<return>.load", "function:checkout.ts#price", 10],
  ]);
});

test("attributes class initialization calls to the top-level class", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      "class Base {}",
      "function chooseBase() { return Base; }",
      "function initialize() {}",
      "function stored() {}",
      "function decorate() { return (_target: unknown) => {}; }",
      "@decorate()",
      "class Child extends chooseBase() {",
      "  static {",
      "    initialize();",
      "    const later = () => stored();",
      "  }",
      "}",
    ].join("\n"),
  });

  const { calls, diagnostics } = resolveTypeScriptCalls(configPath);
  expect(diagnostics).toBeUndefined();
  expect(calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    ["class:checkout.ts#Child", "function:checkout.ts#decorate", 6],
    ["class:checkout.ts#Child", "function:checkout.ts#chooseBase", 7],
    ["class:checkout.ts#Child", "function:checkout.ts#initialize", 9],
    ["class:checkout.ts#Child", "function:checkout.ts#stored", 10],
    ["variable:checkout.ts#Child::later", "function:checkout.ts#stored", 10],
  ]);
});

test("traces calls in functions assigned directly to class fields", () => {
  using fixture = createTempDirectory("callable-fields");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      "function defaultAmount() { return 1; }",
      "function price(amount: number) { return amount; }",
      "class Cart {",
      "  total = (amount = defaultAmount()) => price(amount);",
      "  static quickTotal = (function () { return price(1); });",
      "}",
      "export function checkout(cart: Cart) { return cart.total(); }",
    ].join("\n"),
  });
  const { calls, diagnostics } = resolveTypeScriptCalls(configPath);
  expect(diagnostics).toBeUndefined();
  const cart = "class:checkout.ts#Cart";
  const total = "property:checkout.ts#Cart%23total";
  const quickTotal = "property:checkout.ts#Cart.quickTotal";
  const amount = "function:checkout.ts#defaultAmount";
  const price = "function:checkout.ts#price";
  expect(calls.filter(({ calleeId }) => calleeId === amount || calleeId === price)
    .map(({ callerId, calleeId, line }) => [callerId, calleeId, line])).toEqual([
    [total, amount, 4], [cart, amount, 4],
    [total, price, 4], [cart, price, 4],
    [quickTotal, price, 5], [cart, price, 5],
  ]);
  const graph = buildTypeScriptGraph(configPath);
  const { dependents } = findDependents(graph, [price], undefined, { edgeKinds: new Set(["CALLS"]) });
  expect(dependents.find(({ id }) => id === "function:checkout.ts#checkout")).toMatchObject({
    distance: 2,
    path: [{ from: "function:checkout.ts#checkout", to: total }, { from: total, to: price }],
  });
});

test("attributes decorator factory calls on class members to the class", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      "function decorate() { return (_value: unknown, _context: unknown) => {}; }",
      "function initialize() { return 1; }",
      "export class Service {",
      "  @decorate()",
      "  field = initialize();",
      "  @decorate()",
      "  run() { return this.field; }",
      "  @decorate()",
      "  get extra() { return this.field; }",
      "}",
    ].join("\n"),
  });

  const { calls, diagnostics } = resolveTypeScriptCalls(configPath);
  expect(diagnostics).toBeUndefined();
  expect(calls.filter(({ calleeId }) => calleeId === "function:checkout.ts#decorate")).toEqual(
    [4, 6, 8].map(line => ({
      callerId: "class:checkout.ts#Service", calleeId: "function:checkout.ts#decorate",
      file: "checkout.ts", line, column: 4,
    })),
  );
});

test("attributes calls in nested destructuring defaults to the bindings they supply", () => {
  using fixture = createTempDirectory("calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      "function leaf() { return 1; }",
      "function pair(): [number?, number?] { return []; }",
      "function source(): { pair?: [number?, number?]; sibling: number } { return { sibling: 0 }; }",
      "const { pair: [a = leaf(), b] = pair(), sibling } = source();",
    ].join("\n"),
  });

  const { calls } = resolveTypeScriptCalls(configPath);
  expect(calls.map(({ callerId, calleeId }) => [callerId, calleeId])).toEqual([
    ["variable:checkout.ts#a", "function:checkout.ts#leaf"],
    ["variable:checkout.ts#a", "function:checkout.ts#pair"],
    ["variable:checkout.ts#b", "function:checkout.ts#pair"],
    ["variable:checkout.ts#a", "function:checkout.ts#source"],
    ["variable:checkout.ts#b", "function:checkout.ts#source"],
    ["variable:checkout.ts#sibling", "function:checkout.ts#source"],
  ]);
});

test("attributes default callbacks to their parameter or destructured binding owner", () => {
  using fixture = createTempDirectory("default-callbacks");
  const config = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "checkout.ts": [
      "function work() { return 1; }",
      "export function execute(callback = (() => work())) { return callback(); }",
      "export const { run = function () { return work(); }, other = 0 } = {};",
      "export function stored() { return [{ callback: () => work() }]; }",
      "export function returned() { return function* iterate() { yield work(); }; }",
      "export const arrow = () => () => work();",
    ].join("\n"),
  });
  const graph = buildTypeScriptGraph(config, { includeDiagnostics: true });
  expect(graph.diagnostics).toBeUndefined();
  expect(graph.incoming.get("function:checkout.ts#work")?.map(edge => [edge.kind, edge.from])).toEqual([
    ["CALLS", "function:checkout.ts#arrow::<return>"],
    ["CALLS", "function:checkout.ts#execute"],
    ["CALLS", "function:checkout.ts#returned"],
    ["CALLS", "function:checkout.ts#returned::<return>"],
    ["CALLS", "variable:checkout.ts#arrow"],
    ["CALLS", "variable:checkout.ts#run"],
  ]);
});
