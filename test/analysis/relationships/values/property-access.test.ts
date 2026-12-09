import { expect, test } from "vitest";
import { findDependents } from "../../../../src/graph/dependency-traversal.ts";
import { buildTypeScriptGraph } from "../../../../src/analysis/graph/typescript-graph.ts";
import { singleFileProject } from "../../../fixtures/single-file-project.ts";

test("distinguishes reads, writes, and assignments to properties of a variable", () => {
  using fixture = singleFileProject("entry.ts", [
    "export let counter = 0, alternate = 0;",
    "const fallback = 1;",
    "export const state = { value: 0 };",
    "export function update(values: number[]) {",
    "  counter = fallback;",
    "  counter += 2;",
    "  ++counter;",
    "  [counter, alternate = fallback] = values;",
    "  ({ counter, other: alternate } = { counter: 1, other: 2 });",
    "  for (counter of values) { state.value = counter; }",
    "  return { counter };",
    "}",
  ]);

  const graph = buildTypeScriptGraph(fixture.configPath);
  const accesses = graph.outgoing.get("function:entry.ts#update")?.map(({ kind, to, evidence }) =>
    [kind, to, evidence.map(({ line }) => line)]);
  expect(accesses).toEqual([
    ["READS", "variable:entry.ts#counter", [6, 7, 10, 11]],
    ["READS", "variable:entry.ts#fallback", [5, 8]],
    ["READS", "variable:entry.ts#state", [10]],
    ["WRITES", "property:entry.ts#state.value", [10]],
    ["WRITES", "variable:entry.ts#alternate", [8, 9]],
    ["WRITES", "variable:entry.ts#counter", [5, 6, 7, 8, 9, 10]],
  ]);
});

test("traces writes and reads through different receivers to one declared property", () => {
  using fixture = singleFileProject("cart.ts", [
    "interface Cart { total: number }",
    "type Invoice = { total: number };",
    "declare const cart: Cart;",
    "function set() { cart.total = 10; }",
    'function add(other: Cart) { other["total"] += 1; }',
    "function get(other: Cart) { return other.total; }",
    "function unrelated(other: Invoice) { other.total = 0; }",
    "function ambiguous(item: Invoice | Cart) { item.total = 0; }",
    "function computed(other: Cart, key: keyof Cart) { other[key] = 0; }",
    "class Box { total = 0; static total = 0; }",
    "function clear(box: Box) { box.total = Box.total; }",
    "const slots = { 0: 1 };",
    "function first() { return slots[0]; }",
    "class Counter { #count = 0; add() { this.#count++; } }",
  ]);
  const graph = buildTypeScriptGraph(fixture.configPath);
  const total = "property:cart.ts#Cart%23total";
  expect(graph.incoming.get(total)?.map(({ kind, from, evidence }) => [kind, from, evidence[0].line])).toEqual([
    ["READS", "function:cart.ts#add", 5],
    ["WRITES", "function:cart.ts#add", 5],
    ["READS", "function:cart.ts#get", 6],
    ["WRITES", "function:cart.ts#set", 4],
  ]);
  expect(findDependents(graph, [total], undefined, { edgeKinds: new Set(["WRITES"]) }).dependents.map(({ id }) => id))
    .toEqual(["function:cart.ts#add", "function:cart.ts#set"]);
  expect(graph.incoming.get("variable:cart.ts#cart")?.map(({ kind }) => kind)).toEqual(["READS"]);
  expect(graph.outgoing.get("function:cart.ts#clear")?.map(({ kind, to }) => [kind, to])).toEqual([
    ["READS", "class:cart.ts#Box"],
    ["READS", "property:cart.ts#Box.total"],
    ["TYPE_DEPENDS_ON", "class:cart.ts#Box"],
    ["WRITES", "property:cart.ts#Box%23total"],
  ]);
  expect(graph.incoming.get("property:cart.ts#slots.0")?.map(({ from, kind }) => [from, kind]))
    .toEqual([["function:cart.ts#first", "READS"]]);
  expect(graph.incoming.get("property:cart.ts#Counter%23%23count")?.map(({ from, kind }) => [from, kind]))
    .toEqual([
      ["class:cart.ts#Counter", "READS"],
      ["class:cart.ts#Counter", "WRITES"],
      ["method:cart.ts#Counter%23add", "READS"],
      ["method:cart.ts#Counter%23add", "WRITES"],
    ]);
});

test("keeps private and quoted public member keys distinct", () => {
  using fixture = singleFileProject("box.ts", [
    "class Box {",
    "  #id = 1;",
    "  '#id' = 'label';",
    "  privateId() { return this.#id; }",
    "  publicId() { return this['#id']; }",
    "}",
  ], { target: "es2022" });

  const graph = buildTypeScriptGraph(fixture.configPath);
  const privateId = "property:box.ts#Box%23%23id";
  const publicId = 'property:box.ts#Box%23"%23id"';
  expect(graph.nodes.filter(node => node.kind === "property")).toEqual([
    expect.objectContaining({ id: publicId, inferredType: "string", line: 3 }),
    expect.objectContaining({ id: privateId, inferredType: "number", line: 2 }),
  ]);
  expect(graph.incoming.get(privateId)?.map(({ from }) => from))
    .toEqual(["class:box.ts#Box", "method:box.ts#Box%23privateId"]);
  expect(graph.incoming.get(publicId)?.map(({ from }) => from))
    .toEqual(["class:box.ts#Box", "method:box.ts#Box%23publicId"]);
});
