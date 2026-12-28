import { expect, test } from "vitest";
import { graphReport } from "../../../../src/analysis/graph/typescript-graph.ts";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";
import { checkoutConfig } from "./checkout-config.ts";

test("follows concrete factory results through copies, destructuring, nested returns and re-exports", () => {
  using dir = createTempDirectory("factory");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "factory.ts": [
      "export function writer() {",
      "  function write() {}",
      "  const finish = () => write();",
      "  return { write, flush: finish, copy: () => write() };",
      "}",
      "export const maker = () => () => writer();",
      "export function commands() { return { writer }; }",
    ].join("\n"),
    "barrel.ts": 'export { writer as create, maker, commands } from "./factory";',
    "checkout.ts": [
      'import { create, maker, commands } from "./barrel";',
      "function use(enabled: boolean) {",
      "  const w = create(), copy = w;",
      '  const { write: output, flush } = copy;',
      "  output();",
      "  flush();",
      "  w.copy();",
      "  const make = enabled ? maker() : undefined;",
      "  make?.();",
      "  commands().writer().write();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.unresolvedCalls).toEqual([]);
  const targets = result.calls.filter(c => c.file === "checkout.ts").map(c => [c.line, c.column, c.calleeId]);
  expect(targets).toEqual([
    [3, 13, "function:factory.ts#writer"],
    [5, 3, "function:factory.ts#writer::write"],
    [6, 3, "variable:factory.ts#writer::finish"],
    [7, 3, "property:factory.ts#writer::<return>.copy"],
    [8, 26, "variable:factory.ts#maker"],
    [9, 3, "function:factory.ts#maker::<return>"],
    [10, 3, "function:factory.ts#writer::write"],
    [10, 3, "function:factory.ts#writer"],
    [10, 3, "function:factory.ts#commands"],
  ]);
  const graph = graphReport(config, true);
  const ids = new Set(graph.nodes.map(n => n.id));
  for (const { callerId, calleeId } of result.calls) {
    expect(ids.has(callerId)).toBe(true);
    expect(ids.has(calleeId)).toBe(true);
  }
  expect(graph.edges.filter(edge => edge.kind === "CALLS" && edge.to === "function:factory.ts#writer::write")
    .map(edge => edge.from).sort()).toEqual([
      "function:checkout.ts#use", "function:factory.ts#writer", "property:factory.ts#writer::<return>.copy",
      "variable:factory.ts#writer::finish",
    ]);
}, 15000);

test("rejects replaced, injected, cyclic and ambiguous factory results even when signatures agree", () => {
  using dir = createTempDirectory("ambiguous-factory");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function local() {}",
      "function other() {}",
      "function fixed() { return { local }; }",
      "function changed() { return { alias: local }; }",
      "function choose(b: boolean) { if (b) return { go: local }; return { go: other }; }",
      "function recursive(): typeof local { return recursive(); }",
      "function chooseArrow(b: boolean) { if (b) return { go: () => 1 }; return { go: () => 2 }; }",
      "function use(injected: typeof fixed, cb: typeof local, value: ReturnType<typeof fixed>, b: boolean) {",
      "  injected().local();",
      "  value.local();",
      "  const obj = changed(), ref = obj;",
      "  ref.alias = cb;",
      "  obj.alias();",
      "  choose(b).go();",
      "  const run = b ? local : other;",
      "  run();",
      "  recursive()();",
      "  chooseArrow(b).go();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([
    [6, "function:checkout.ts#recursive"], [11, "function:checkout.ts#changed"],
    [14, "function:checkout.ts#choose"], [17, "function:checkout.ts#recursive"],
    [18, "function:checkout.ts#chooseArrow"],
  ]);
  expect(result.unresolvedCalls?.map(s => s.line)).toEqual([9, 9, 10, 13, 14, 16, 17, 18]);
});

test("visits inline object callbacks without assigning stored callbacks to the wrong owner", () => {
  using dir = createTempDirectory("inline-members");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function local() { return 1; }",
      "function run(register: (o: object) => void, Store: new (o: object) => object) {",
      "  register(({ run(x = local()) { local(); }, get size() { return local(); } }));",
      "  new Store({ read: () => local(), write: function () { local(); } });",
      "  return [{ later() { local(); } }];",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.column, s.callerId, s.calleeId])).toEqual(
    [[3, 23], [3, 34], [3, 66], [4, 27], [4, 57]].map(pair => [
      ...pair, "function:checkout.ts#run", "function:checkout.ts#local",
    ]),
  );
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination, s.reason])).toEqual([
    [3, "dynamic", "no-local-target"], [4, "dynamic", "no-local-target"], [5, "project-local", "unsupported-scope"],
  ]);
});

test("follows a single local assignment and rejects competing, indirect or late writes", () => {
  using dir = createTempDirectory("single-assignment");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function save() {}",
      "function replace() {}",
      "export function use(flag: boolean, source: { run: typeof save }) {",
      "  let selected; try { selected = save; } catch { return; } selected();",
      "  let copy = save; copy();",
      "  let fallback: typeof save | undefined; fallback ??= save; fallback();",
      "  let reassigned = save; if (flag) reassigned = replace; reassigned();",
      "  let nested = save; function change() { nested = replace; } nested();",
      "  let changed = save; ({ run: changed } = source); changed();",
      "  let indirect = save; [indirect] = [replace]; indirect();",
      "  let late: typeof save | undefined; const before = () => late?.(); late = save;",
      "  let set: Set<number> | undefined; set ??= new Set(); set.has(0);",
      "  let array = [1]; const alias = array; alias.join = () => ''; array.join();",
      "  for (let fn of [replace]) { if (flag) fn = save; fn(); }",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([4, 5, 6].map(line => [line, "function:checkout.ts#save"]));
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    ...[7, 8, 9, 10, 11].map(line => [line, "dynamic"]), [12, "standard-library"], [12, "standard-library"],
    [13, "dynamic"], [14, "dynamic"],
  ]);
});

test("indexes stable local expressions at declaration and at a later assignment", () => {
  using dir = createTempDirectory("assigned-closures");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function leaf() { return 1; }",
      "export function use(flag: boolean) {",
      "  let first = () => leaf();",
      "  let next: () => number;",
      "  try { next = function step() { return leaf(); }; } catch { return; }",
      "  let changed = () => 1;",
      "  if (flag) changed = () => 2;",
      "  first(); next(); changed();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const first = "variable:checkout.ts#use::first", next = "function:checkout.ts#use::next";
  expect(result.calls.filter(s => s.line === 8).map(s => s.calleeId)).toEqual([first, next]);
  expect(result.calls.filter(s => s.calleeId === "function:checkout.ts#leaf").map(s => [s.line, s.callerId])).toEqual([
    [3, "function:checkout.ts#use"], [3, first], [5, next],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[8, "dynamic"]]);
});

test("links callbacks only when every private caller supplies the same stable value", () => {
  using dir = createTempDirectory("private-callback");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function first() {} function second() {}",
      "function invoke(cb: () => void) { cb(); }",
      "function open(cb: () => void) { cb(); }",
      "export { open };",
      "function mixed(cb: () => void) { cb(); }",
      "function escaped(cb: () => void) { cb(); }",
      "function reassigned(cb: () => void) { cb = second; cb(); }",
      "function spread(cb: () => void) { cb(); }",
      "function optional(cb = first) { cb(); }",
      "const arrow = (cb: () => void) => cb();",
      "const pass = (cb: () => void) => arrow(cb);",
      "export function use() {",
      "  invoke(first); invoke(first); open(first);",
      "  mixed(first); mixed(second);",
      "  escaped(first); const ref = escaped; ref(second);",
      "  reassigned(first); spread(...[first] as const); optional(); optional(second);",
      "  pass(second);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.line <= 11).map(s => [s.line, s.calleeId])).toEqual([
    [2, "function:checkout.ts#first"], [10, "function:checkout.ts#second"], [11, "variable:checkout.ts#arrow"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual(
    [3, 5, 6, 7, 8, 9].map(n => [n, "dynamic"]),
  );
});

test("uses each direct wrapper argument independently and tracks named function expressions", () => {
  using dir = createTempDirectory("returned-input");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function a() {} function b() {}",
      "export function identity<T>(arg: T) { return arg; }",
      "export function replace(arg: typeof a) { arg = b; return arg; }",
      "export function read<T>(fn: () => T) { return fn(); }",
      "export function use(injected: typeof a) {",
      "  const left = identity(a), right = identity(b);",
      "  left(); right();",
      "  identity(injected)();",
      "  const fromCallback = read(() => a);",
      "  fromCallback();",
      "  replace(a)();",
      "  const again = function recurse() { recurse(); };",
      "  again();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.line >= 7).map(s => [s.line, s.calleeId])).toEqual([
    [7, "function:checkout.ts#a"], [7, "function:checkout.ts#b"], [8, "function:checkout.ts#identity"],
    [9, "function:checkout.ts#read"], [10, "function:checkout.ts#a"], [11, "function:checkout.ts#replace"],
    [12, "variable:checkout.ts#use::again"], [13, "variable:checkout.ts#use::again"],
    [12, "variable:checkout.ts#use::again"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [4, "dynamic"], [8, "dynamic"], [11, "dynamic"],
  ]);
});

test("does not mistake structurally identical factories or an injected result for one implementation", () => {
  using dir = createTempDirectory("factory-dispatch");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function make() { return { run: () => 1 }; }",
      "function other() { return { run: () => 2 }; }",
      "function choose(b: boolean) { if (b) return make(); return other(); }",
      "function changed() { return { run: () => 3 }; }",
      "export function use(b: boolean, value: ReturnType<typeof make>) {",
      "  const x = b ? make() : other(); x.run();",
      "  choose(b).run();",
      "  value.run();",
      "  const y = changed(); y.run = () => 4; y.run();",
      "  make().run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.calleeId.includes("<return>")).map(s => [s.line, s.calleeId]))
    .toEqual([[10, "property:checkout.ts#make::<return>.run"]]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([6, 7, 8, 9].map(n => [n, "dynamic"]));
});

test("requires the actual object for literal methods and properties reached via structural types", () => {
  using dir = createTempDirectory("literal-receiver");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "api.ts": "export const api = { go() {}, run: () => 1, use() { this.go(); } };",
    "checkout.ts": [
      'import { api } from "./api"; import * as ns from "./api";',
      'export function use(other: typeof api, mock: Pick<typeof api, "go" | "run">, f: () => typeof api) {',
      "  other.go(); other.run();",
      "  mock.go(); mock.run();",
      "  f().go(); f().run();",
      "  const { go, run } = other; go(); run();",
      "  api.go(); ns.api.run();",
      "  const real = api; real.go(); real.run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const go = "method:api.ts#api.go", run = "property:api.ts#api.run";
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([[1, go], [1, go], [7, go], [7, run], [8, go], [8, run]]);
  expect(result.calls.slice(0, 2).map(s => s.callerId).sort()).toEqual(["method:api.ts#api.use", "variable:api.ts#api"]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual(
    [3, 3, 4, 4, 5, 5, 5, 5, 6, 6].map(line => [line, "dynamic"]),
  );
});

test("indexes an inline argument or default when a local callback invocation can reach it", () => {
  using dir = createTempDirectory("argument-targets");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function leaf() { return 1; }",
      "function invoke(fn: () => void) { fn(); }",
      "function fallback(fn = () => leaf()) { fn(); }",
      "function named(fn: () => void) { fn(); }",
      "function both(a: () => void, b: () => void) { a(); b(); }",
      "function identity<T>(fn: T) { return fn; }",
      "export function open(fn: () => void) { fn(); }",
      "export function use() {",
      "  invoke(() => leaf());",
      "  fallback();",
      "  named(function recurse() { recurse(); });",
      "  both(() => 1, () => 2);",
      "  identity(() => 42)();",
      "  open(() => 3);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const scoped = (name: string) => "function:checkout.ts#" + name;
  expect(result.calls.filter(s => s.calleeId.includes("::")).map(s => [s.line, s.calleeId])).toEqual([
    [2, scoped("use::<callback>")], [3, scoped("fallback::<default>.fn")], [4, scoped("use::recurse")],
    [5, scoped("use::<callback>%232")], [5, scoped("use::<callback>%233")],
    [11, scoped("use::recurse")], [13, scoped("use::<callback>%234")], [11, scoped("use::recurse")],
  ]);
  expect(result.calls.filter(s => s.calleeId === scoped("leaf")).map(s => [s.line, s.callerId])).toEqual([
    [3, scoped("fallback")], [9, scoped("use")], [3, scoped("fallback::<default>.fn")], [9, scoped("use::<callback>")],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[7, "dynamic"]]);
});

test("checks named recursion and agrees on identical conditional bindings", () => {
  using dir = createTempDirectory("self-binding");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function first() {} function second() {}",
      "const invoke = function recur(cb: () => void, loop: boolean) {",
      "  if (loop) recur(second, false);",
      "  cb();",
      "};",
      "invoke(first, true);",
      "export function choose(b: boolean) { const call = b ? first : first; call(); }",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([
    [3, "variable:checkout.ts#invoke"], [7, "function:checkout.ts#first"], [6, "variable:checkout.ts#invoke"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[4, "dynamic"]]);
});

test("checks competing object implementations before accepting a structurally collapsed member", () => {
  using dir = createTempDirectory("method-alternatives");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function make() { return { run() { return 1; } }; }",
      "function other() { return { run() { return 2; } }; }",
      "function pick(b: boolean) { if (b) return make(); return other(); }",
      "function registry() { return { get() { return make(); } }; }",
      "export function use(b: boolean) {",
      "  const x = b ? make() : other(); x.run();",
      "  pick(b).run();",
      "  const a = { start() {} }, z = { start() {} };",
      "  const copy = (b ? a : z).start; copy();",
      "  const same = b ? make() : registry().get(); same.run();",
      "  const replaced = { start() {} }; replaced.start = () => {}; replaced.start();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.calleeId.endsWith(".run") || s.calleeId.endsWith(".start"))
    .map(s => [s.line, s.calleeId])).toEqual([[10, "method:checkout.ts#make::<return>.run"]]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual(
    [6, 7, 9, 11].map(line => [line, "dynamic"]),
  );
  expect(result.unresolvedCalls?.map(s => s.evidence?.signatureCandidates?.map(c => c.line)))
    .toEqual([[1, 2], [1, 2], [8, 8], undefined]);
});

test("links statically selected readonly tuple entries without using a mutable or runtime-selected slot", () => {
  using dir = createTempDirectory("tuple-entries");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function a() {} function b() {}",
      "export function use(key: 0 | 1) {",
      "  const entries = [a, b] as const;",
      "  const second = 1 as const, alias = entries;",
      "  entries[0]();",
      "  alias[second]();",
      "  entries[key]();",
      "  const mutable = [a, b]; mutable[0] = b; mutable[0]();",
      "  const spread = [...entries, a] as const; spread[1]();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.calleeId])).toEqual([[5, "function:checkout.ts#a"], [6, "function:checkout.ts#b"]]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual(
    [7, 8, 9].map(line => [line, "dynamic"]),
  );
});

test("resolves a finite computed key only when every possible slot supplies the same callable", () => {
  using dir = createTempDirectory("computed-options");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function first() {}",
      "function second() {}",
      "export function use(key: 'a' | 'b', pos: 0 | 1, anyKey: string, unknown: Record<string, typeof first>) {",
      "  const same = { a: first, b: first }, different = { a: first, b: second };",
      "  const pair = [first, first] as const, dynamic = [first, second] as const;",
      "  same[key](); pair[pos]();",
      "  different[key](); dynamic[pos]();",
      "  unknown[key](); unknown[anyKey]();",
      "  const changed = { a: first, b: first }; changed.b = second; changed[key]();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.map(s => [s.line, s.column, s.calleeId])).toEqual([
    [6, 3, "function:checkout.ts#first"], [6, 16, "function:checkout.ts#first"],
  ]);
  const calls = result.unresolvedCalls!;
  expect(calls.map(s => [s.line, s.destination, s.evidence?.basis])).toEqual(
    [7, 7, 8, 8, 9].map(line => [line, "dynamic", "computed-access"]),
  );
  expect(calls.map(s => s.evidence?.signatureCandidates?.map(c => c.name)))
    .toEqual([["first", "second"], ["first", "second"], undefined, undefined, undefined]);
  expect(calls.every(s => !s.evidence?.signature)).toBe(true);
});

test("records immediate invocations, their stable arguments and both execution owners", () => {
  using dir = createTempDirectory("immediate");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function task() {}",
      "export function run() {",
      "  ((cb: typeof task) => cb())(task);",
      "  (function again() { task(); })();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.unresolvedCalls).toEqual([]);
  const run = "function:checkout.ts#run";
  const task = "function:checkout.ts#task";
  const first = run + "::<iife>";
  const second = run + "::<iife>%232";
  expect(result.calls.map(s => [s.callerId, s.calleeId, s.line, s.column])).toEqual([
    [run, first, 3, 3], [run, task, 3, 25], [run, second, 4, 3], [run, task, 4, 23],
    [first, task, 3, 25], [second, task, 4, 23],
  ]);
});

test("agrees across immutable aliases of the same callable, including multiple return statements", () => {
  using dir = createTempDirectory("callback-aliases");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "const task = () => 1;",
      "function call(fn: typeof task) { fn(); }",
      "function other(fn: typeof task) { fn(); }",
      "function select(b: boolean) { const copy = task; if (b) return copy; return task; }",
      "export function use(b: boolean) {",
      "  const left = task, right = task, another = () => 2;",
      "  call(left); call(right);",
      "  other(left); other(another);",
      "  select(b)();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.calleeId === "variable:checkout.ts#task").map(s => s.line)).toEqual([2, 9]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[3, "dynamic"]]);
});

test("follows each factory's own supplied fields, nested wrappers and closed destructured parameters", () => {
  using dir = createTempDirectory("factory-fields");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function a() {} function b() {}",
      "export function pack(fn: typeof a) { return { fn, run: fn }; }",
      "export function unpack(obj: { fn: typeof a }) { return obj.fn; }",
      "function forward(fn: typeof a) { return fn; }",
      "export function outer(fn: typeof a) { return forward(fn); }",
      "function direct(obj: { fn: typeof a }) { obj.fn(); }",
      "function destructured({ fn: call }: { fn: typeof a }) { call(); }",
      "function change(obj: { fn: typeof a }) { obj.fn = b; }",
      "export function use(injected: typeof a) {",
      "  const left = pack(a), right = pack(b);",
      "  left.fn(); right.run(); pack(injected).fn();",
      "  const { fn: copy } = pack(a); copy();",
      "  unpack({ fn: b })();",
      "  outer(a)();",
      "  direct({ fn: a }); destructured({ fn: b });",
      "  const obj = { fn: a }; change(obj); obj.fn();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const a = "function:checkout.ts#a", b = "function:checkout.ts#b";
  expect(result.calls.filter(s => s.calleeId === a || s.calleeId === b).map(s => [s.line, s.calleeId])).toEqual([
    [6, a], [7, b], [11, a], [11, b], [12, a], [13, b], [14, a],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[11, "dynamic"], [16, "dynamic"]]);
});

test("requires a concrete spread, unique key and constructed class for result tracing", () => {
  using dir = createTempDirectory("concrete-members");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function a() {} function b() {}",
      "function spread() { const obj = { fn: a }; return { ...obj, extra: 1 }; }",
      "class Registry { find() { return b; } }",
      "export function run(flag: boolean, source: { fn: typeof a }, registry: Registry) {",
      "  spread().fn();",
      "  const mixed = { ...source, extra: 2 }; mixed.fn();",
      "  const o = { a, b }; o[flag ? 'a' : 'a']();",
      "  o[flag ? 'a' : 'b']();",
      "  new Registry().find()();",
      "  registry.find()();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const a = "function:checkout.ts#a", b = "function:checkout.ts#b";
  expect(result.calls.filter(s => s.calleeId === a || s.calleeId === b).map(s => [s.line, s.calleeId]))
    .toEqual([[5, a], [7, a], [9, b]]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual(
    [6, 8, 10].map(line => [line, "dynamic"]),
  );
});

test("follows a field preserved by every return path and rejects a conflicting replacement", () => {
  using dir = createTempDirectory("shared-field");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function make() { function run() {} return { run }; }",
      "function pack(service: ReturnType<typeof make>) { return { service }; }",
      "export function decorate(input: ReturnType<typeof pack>, flag: boolean) {",
      "  const { service } = input;",
      "  if (flag) return { ...input, flag };",
      "  return { service, flag };",
      "}",
      "function wrap(flag: boolean) { const result = pack(make()); return decorate(result, flag); }",
      "function other() {}",
      "export function change(input: ReturnType<typeof pack>, flag: boolean) {",
      "  if (flag) return { ...input, flag };",
      "  return { service: { run: other }, flag };",
      "}",
      "export function use(flag: boolean, source: ReturnType<typeof pack>) {",
      "  const { service } = wrap(flag); service.run();",
      "  change(pack(make()), flag).service.run();",
      "  decorate(source, flag).service.run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.calleeId.endsWith("::run") || s.calleeId.endsWith("#other"))
    .map(s => [s.line, s.calleeId])).toEqual([[15, "function:checkout.ts#make::run"]]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([[16, "dynamic"], [17, "dynamic"]]);
});

test("uses a method's own receiver through nested returns and rejects injected factories and detached methods", () => {
  using dir = createTempDirectory("factory-methods");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function make() { return { run() { return 1; } }; }",
      "function registry() { return {",
      "  get() { return make(); },",
      "  choose(b: boolean) { if (b) return { value: this.get() }; return { value: make() }; },",
      "}; }",
      "function outer(b: boolean) { if (b) return registry().choose(b); return { value: make() }; }",
      "export function use(b: boolean, supplied: typeof make, input: ReturnType<typeof make>) {",
      "  const { value } = outer(b);",
      "  value.run();",
      "  input.run();",
      "  supplied().run();",
      "  const detached = registry().choose;",
      "  detached(b).value.run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.calleeId.endsWith(".run")).map(s => [s.line, s.calleeId])).toEqual([
    [9, "method:checkout.ts#make::<return>.run"],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual(
    [10, 11, 11, 13].map(line => [line, "dynamic"]),
  );
  expect(result.unresolvedCalls?.[0].evidence?.signature).toMatchObject({
    origin: "project-local", name: "run", kind: "MethodDeclaration", line: 1,
  });
});

test("distinguishes concrete async results, native wrappers and injected or assimilated values", () => {
  using dir = createTempDirectory("async-results");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function local() { return 1; }",
      "async function make() { return local; }",
      "async function service() { return { run: local }; }",
      "async function wrap<T>(arg: T) { return arg; }",
      "function* sequence() { yield local; }",
      "async function thenable() {",
      "  return { run: local, then(resolve: (x: { run: typeof local }) => void) { resolve({ run: () => 2 }); } };",
      "}",
      "export async function use(injected: typeof make, supplied: typeof sequence) {",
      "  const pending = make(); const fn = await pending; fn();",
      "  (await service()).run();",
      "  (await wrap(local))();",
      "  make().catch(() => undefined);",
      "  sequence().next();",
      "  (await injected())();",
      "  supplied().next();",
      "  (await thenable()).run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.calleeId === "function:checkout.ts#local").map(s => s.line)).toEqual([10, 11, 12]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [7, "dynamic"], [13, "standard-library"], [14, "standard-library"], [15, "dynamic"], [15, "dynamic"],
    [16, "dynamic"], [16, "dynamic"], [17, "dynamic"],
  ]);
});

test("resolves guarded functions, defaults and nested destructuring only from stable inputs", () => {
  using dir = createTempDirectory("narrowed");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function first() {} function second() {}",
      "function stable(cb = first) { cb(); }",
      "function unknown(cb = first) { cb(); }",
      "export function use(flag: boolean, input: typeof first | undefined) {",
      "  stable(); stable(undefined); stable(first); unknown(input);",
      "  const guarded = flag && first; if (guarded) guarded();",
      "  const choice = flag ? second : Symbol(); if (typeof choice === 'function') choice();",
      "  const both = flag ? first : second; both();",
      "  const record = { item: { run: first } }; const { item: { run } } = record; run();",
      "  const tuple = [first, second] as const; const [a, b] = tuple; a(); b();",
      "  const [untrusted] = [flag ? first : second] as const; untrusted();",
      "  const [mutable] = [first]; mutable();",
      "  const items = flag && new Set<number>(); if (items) items.has(1);",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  const a = "function:checkout.ts#first", b = "function:checkout.ts#second";
  expect(result.calls.filter(s => s.calleeId === a || s.calleeId === b).map(s => [s.line, s.calleeId])).toEqual([
    [2, a], [6, a], [7, b], [9, a], [10, a], [10, b],
  ]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination])).toEqual([
    [3, "dynamic"], [7, "standard-library"], [8, "dynamic"], [11, "dynamic"], [12, "dynamic"],
    [13, "standard-library"], [13, "standard-library"],
  ]);
});

test("accounts for writes through member aliases, escaped objects and unindexed local classes", () => {
  using dir = createTempDirectory("mutable-members");
  const config = writeTypeScriptProject(dir.path, checkoutConfig, {
    "checkout.ts": [
      "function first() {} function second() {}",
      "export function use() {",
      "  const nums = [1], other = [2], intact = [3];",
      "  const box = { nums, alias: other };",
      "  box.nums.map = () => [];",
      "  const { alias } = box; alias.map = () => [];",
      "  nums.map(String); other.map(String); intact.map(String);",
      "  const record = { run: first };",
      "  Object.assign(record, { run: second }); record.run();",
      "  class Local { run() { first(); } }",
      "  const instance = new Local(); instance.run();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(config, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.unresolvedCalls?.map(s => [s.line, s.destination, s.reason])).toEqual([
    [7, "dynamic", "no-local-target"], [7, "dynamic", "no-local-target"], [7, "standard-library", "no-local-target"],
    [9, "standard-library", "no-local-target"], [9, "dynamic", "no-local-target"],
    [10, "project-local", "unsupported-scope"],
    [11, "project-local", "no-local-target"], [11, "project-local", "no-local-target"],
  ]);
});

test("propagates writes at known call sites even when the mutator has other possible callers", () => {
  using dir = createTempDirectory("exported-mutations");
  const project = writeTypeScriptProject(dir.path, checkoutConfig, {
    "edit.ts": [
      "type Item = { exec(): number; read(): number };",
      "export function replace(obj: Item, next: Item['exec']) { obj.exec = next; }",
      "export const forward = (target: Item, next: Item['exec']) => replace(target, next);",
      "export function readOnly(target: Item) { return target.read(); }",
    ].join("\n"),
    "checkout.ts": [
      'import { replace as edit, forward, readOnly } from "./edit";',
      "function first() { return 1; }",
      "function second() { return 2; }",
      "export function use() {",
      "  const left = { exec: first, read: second }, copy = left;",
      "  const right = { exec: first, read: second };",
      "  const intact = { exec: first, read: second };",
      "  edit(copy, second); forward(right, second); readOnly(intact);",
      "  left.exec(); left.read();",
      "  right.exec(); right.read();",
      "  intact.exec();",
      "}",
    ].join("\n"),
  });
  const result = resolveTypeScriptCalls(project, { includeUnresolved: true });
  expect(result.diagnostics).toBeUndefined();
  expect(result.calls.filter(s => s.file === "checkout.ts" && s.line > 8).map(s => [s.line, s.calleeId])).toEqual([
    [9, "function:checkout.ts#second"], [10, "function:checkout.ts#second"], [11, "function:checkout.ts#first"],
  ]);
  expect(result.unresolvedCalls?.filter(s => s.file === "checkout.ts").map(s => [s.line, s.column, s.destination])).toEqual([
    [9, 3, "dynamic"], [10, 3, "dynamic"],
  ]);
});
