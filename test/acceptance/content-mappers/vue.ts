import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphReport } from "../../../src/analysis/graph/typescript-graph.ts";
import type { resolveTypeScriptCalls } from "../../../src/analysis/relationships/calls/typescript-calls.ts";
import type { DependencyEdge, DependencyKind } from "../../../src/graph/dependency-graph.ts";
import type { findDependents } from "../../../src/graph/dependency-traversal.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { checkMapper, optIn, report, tsc, vueProject, type Inspection } from "./project.ts";
import {
  aliases, app, badge, bindings, card, controls, dynamicFiles, files, implicit, inlineProps, invocations, label, list,
  methods, otherMapper, parent, restProps,
  regressionFiles, setup, toolbar, unknown, unresolvedFiles, unused,
} from "./vue-project.ts";

type Calls = ReturnType<typeof resolveTypeScriptCalls>;
type Impact = ReturnType<typeof findDependents> & { diagnostics?: unknown[] };
type Position = [line: number, column: number];

// Cache only detached JSON. A focused test can always create its own clean application.
function observe<T extends { diagnostics?: readonly unknown[] }>(...args: string[]) {
  return observeFiles<T>(files, ...args);
}

function observeFiles<T extends { diagnostics?: readonly unknown[] }>(sources: Record<string, string>, ...args: string[]) {
  let result: T | undefined;
  return () => {
    if (!result) {
      using p = vueProject(sources);
      result = report<T>(p.path, ...args, optIn);
    }
    assert.deepEqual(result.diagnostics ?? [], []);
    return result;
  };
}

const graph = observe<GraphReport>("-graph");
const calls = observe<Calls>("-calls", "-include-unresolved");
const components = Object.keys(files).filter(file => file.endsWith(".vue")).sort();
const component = (file: string) => "file:" + file;
const variable = (file: string, name: string) => "variable:" + file + "#" + name;
const props = variable(card, "props");
const heading = variable(card, "heading");
const items = variable(list, "items");
const enabled = variable(list, "enabled");
const count = variable(list, "count");
const cardProps = "interface:src/model.ts#CardProps";
const price = "property:src/model.ts#Product%23price";
const format = "function:src/format.ts#formatPrice";
const caption = "function:src/format.ts#caption";
const record = "function:src/format.ts#record";
const save = "function:" + card + "#saveProduct";
const cart = "function:src/useCart.ts#useCart";

function edge(from: string, kind: DependencyKind, to: string, file: string, ...positions: Position[]): DependencyEdge {
  return { from, kind, to, evidence: positions.map(([line, column]) => ({ file, line, column })) };
}

function template(file: string, kind: DependencyKind, to: string, ...positions: Position[]) {
  return edge(component(file), kind, to, file, ...positions);
}

function renders(parent: string, child: string, ...positions: Position[]) {
  return template(parent, "RENDERS", component(child), ...positions);
}

function checkCalls(target: string, ...expected: DependencyEdge[]) {
  const edges = graph().edges.filter(e => e.to === target && e.kind === "CALLS");
  const resolved = calls().calls.filter(c => c.calleeId === target);
  const byOwner = (a: DependencyEdge, b: DependencyEdge) => a.from.localeCompare(b.from);
  assert.deepEqual(edges.sort(byOwner), expected.sort(byOwner));
  const sites = expected.flatMap(e => e.evidence.map(s => [e.from, s.file, s.line, s.column]));
  assert.deepEqual(resolved.map(c => [c.callerId, c.file, c.line, c.column]).sort(), sites.sort());
  assert.deepEqual(calls().unresolvedCalls?.filter(c => resolved.some(r =>
    c.file === r.file && c.line === r.line && c.column === r.column)), []);
}

test("CM-CONFIG / compiler control accepts the Vue component tree and template expressions", () => {
  using p = vueProject(files);
  const control = runCli(tsc, p.path, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(control.status, 0, control.stdout + control.stderr);
});

test("CM-CONFIG / compiler control locates only the unresolved global beside a local component", () => {
  using p = vueProject(unresolvedFiles);
  const control = runCli(tsc, p.path, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(control.status, 2, control.stderr);
  assert.match(control.stdout, /src\/Unknown\.vue\(4,21\): error TS2339: .*MissingGlobal/);
  assert.equal(control.stdout.match(/error TS/g)?.length, 1, control.stdout);
});

test("CM-IDENTITY / the active Vue mapper covers ordinary, setup, combined and template-only components", () => {
  const inspection = observe<Inspection>("-inspect")();
  checkMapper(inspection, "@vue/content-mapper", "active", components, [], "4.0.0-alpha.14");
  assert.deepEqual(graph().sourceFiles.filter(f => f.endsWith(".vue")).sort(), components);
  assert.deepEqual(graph().nodes.filter(n => n.id.endsWith(".vue")).map(n => n.id).sort(), components.map(component));
});

const appList = renders(app, list, [6, 10]);
const listCard = renders(list, card, [11, 6]);
const cardLabel = renders(card, label, [15, 4]);

test("CM-RENDERS / direct PascalCase, aliased and kebab-case tags form the authored component tree", () => {
  const parents = [app, list, card].map(component);
  assert.deepEqual(graph().edges.filter(e => e.kind === "RENDERS" && parents.includes(e.from)), [
    appList, renders(app, toolbar, [6, 25]), cardLabel, listCard,
  ]);
});

test("CM-RENDERS / an ordinary script registers a local alias for a template-only child", () => {
  assert.deepEqual(graph().edges.filter(e => e.kind === "RENDERS" && e.from === component(toolbar)),
    [renders(toolbar, badge, [6, 12])]);
});

test("CM-RENDERS / a namespace tag resolves through a barrel once despite its closing tag", () => {
  assert.deepEqual(graph().edges.filter(e => e.kind === "RENDERS" && e.from === component(controls) && e.to === component(badge)),
    [renders(controls, badge, [13, 4])]);
});

test("CM-RENDERS / two uses of a renamed re-export retain both original opening tags", () => {
  assert.deepEqual(graph().edges.filter(e => e.kind === "RENDERS" && e.from === component(controls) && e.to === component(toolbar)),
    [renders(controls, toolbar, [14, 4], [14, 13])]);
});

test("CM-RENDERS / an unresolved global cannot hide its valid sibling or invent a target", () => {
  using p = vueProject(unresolvedFiles);
  const result = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(result.diagnostics?.map(d => [d.file, d.code, d.line, d.column]), [[unknown, "TS2339", 4, 21]]);
  assert.deepEqual(result.edges.filter(e => e.kind === "RENDERS"), [renders(unknown, badge, [4, 12])]);
  assert.doesNotMatch(JSON.stringify(result.nodes), /MissingGlobal/);
});

test("CM-RENDERS / imports, strings, comments, runtime choices and loop shadows add no renders", () => {
  using p = vueProject(dynamicFiles);
  const { edges } = report<GraphReport>(p.path, "-graph", optIn);
  for (const child of [unused, badge, toolbar]) {
    assert.ok(edges.some(e => e.from === component(controls) && e.kind === "IMPORTS" && e.to === component(child)), child);
  }
  assert.deepEqual(edges.filter(e => e.kind === "RENDERS" && (e.to === component(unused)
    || e.evidence.some(s => s.file === controls && s.line >= 15))), []);
});

test("CM-RENDERS / native HTML elements create neither component nodes nor render sites", () => {
  const result = graph();
  const native = /(?:^|[:/#])(main|section|input|button|span|div|strong)$/i;
  assert.deepEqual(result.nodes.filter(n => native.test(n.id)), []);
  for (const e of result.edges.filter(e => e.kind === "RENDERS")) {
    assert.ok(components.map(component).includes(e.to), e.to);
    for (const s of e.evidence) {
      assert.equal(e.from, component(s.file));
      const tag = files[s.file].split("\n")[s.line - 1].slice(s.column - 2);
      assert.match(tag, /^<(ProductList|Toolbar|Card|price-label|LocalBadge|UI\.Notice|Tools)\b/);
    }
  }
});

test("CM-CALLS / interpolation invokes the imported alias twice at original UTF-16 positions", () => {
  checkCalls(format,
    template(card, "CALLS", format, [16, 38], [18, 27]),
    edge(count, "CALLS", format, list, [7, 30]));
  assert.deepEqual(graph().edges.filter(e => e.to === format && e.kind === "REFERENCES"), []);
});

test("CM-VALUES / a bare event handler is a reference and its invocation is not", () => {
  assert.deepEqual(graph().edges.filter(e => e.to === save && e.kind === "REFERENCES"),
    [template(card, "REFERENCES", save, [16, 19])]);
  assert.deepEqual(calls().calls.filter(c => c.file === card && c.line === 16 && c.column === 19), []);
});

test("CM-CALLS / only the explicit event invocation calls the local handler", () => {
  checkCalls(save, template(card, "CALLS", save, [17, 19]));
  assert.deepEqual(calls().unresolvedCalls?.filter(c => c.file === card && c.line >= 14), []);
});

test("CM-CALLS / function, method and statement owners exclude shadowed and commented calls", () => {
  checkCalls(record,
    edge(save, "CALLS", record, card, [10, 26]),
    edge("method:" + card + "#Tracker%23track", "CALLS", record, card, [11, 27]),
    edge(component(card), "CALLS", record, card, [12, 1]));
  assert.deepEqual(graph().edges.filter(e => e.to === record && e.kind === "REFERENCES"), []);
});

test("CM-VALUES / a combined template reads the script export and setup binding passed to its child", () => {
  const currency = variable(card, "currency");
  assert.deepEqual(graph().edges.filter(e => e.to === currency || e.to === heading), [
    template(card, "READS", currency, [18, 12]), template(card, "READS", heading, [15, 23]),
  ]);
  checkCalls(caption, edge(heading, "CALLS", caption, card, [9, 17]));
});

test("CM-TYPES / defineProps connects the setup variable to its aliased imported interface", () => {
  assert.deepEqual(graph().edges.filter(e => e.to === cardProps && e.kind === "TYPE_DEPENDS_ON"),
    [edge(props, "TYPE_DEPENDS_ON", cardProps, card, [8, 27])]);
});

test("CM-TYPES / an inline destructured prop retains the application type behind its alias", () => {
  const amount = variable(label, "amount");
  const edges = graph().edges.filter(e => e.from === amount && e.to === "interface:src/model.ts#Product");
  assert.deepEqual(edges, [edge(amount, "TYPE_DEPENDS_ON", "interface:src/model.ts#Product", label, [4, 81])]);
});

test("CM-VALUES / bound props and interpolation read each original property in the chain", () => {
  const item = "property:src/model.ts#CardProps%23item";
  assert.deepEqual(graph().edges.filter(e => e.from === component(card) && [props, item, price].includes(e.to)), [
    template(card, "READS", item, [15, 47], [16, 50]),
    template(card, "READS", price, [15, 52], [16, 55]),
    template(card, "READS", props, [15, 41], [16, 44]),
  ]);
});

test("CM-CALLS / a destructured prop default belongs only to its own binding", () => {
  const fallback = "function:src/format.ts#fallback";
  checkCalls(fallback, edge(variable(label, "unit"), "CALLS", fallback, label, [4, 30]));
});

test("CM-VALUES / the child template reads each destructured prop including the defaulted one", () => {
  assert.deepEqual(graph().edges.filter(e => e.from === component(label) && e.kind === "READS"), [
    template(label, "READS", variable(label, "amount"), [6, 31]),
    template(label, "READS", variable(label, "text"), [6, 20]),
    template(label, "READS", variable(label, "unit"), [6, 44]),
  ]);
});

test("CM-CALLS / both reactive bindings own the aliased composable invocation", () => {
  checkCalls(cart, edge(items, "CALLS", cart, list, [6, 28]), edge(enabled, "CALLS", cart, list, [6, 28]));
});

test("CM-VALUES / a computed callback owns its utility call and reactive input", () => {
  assert.deepEqual(graph().edges.filter(e => e.from === count && (e.kind === "CALLS" || e.kind === "READS")), [
    edge(count, "CALLS", format, list, [7, 30]), edge(count, "READS", items, list, [7, 42]),
  ]);
});

test("CM-VALUES / condition, attribute and list expressions consume the correct setup values", () => {
  assert.deepEqual(graph().edges.filter(e => e.from === component(list) && [count, enabled, items].includes(e.to)), [
    template(list, "READS", count, [10, 35]),
    template(list, "READS", enabled, [10, 18]),
    template(list, "READS", items, [11, 27]),
  ]);
});

test("CM-VALUES / v-model reads and writes its ref at one authored site", () => {
  const query = variable(controls, "query");
  assert.deepEqual(graph().edges.filter(e => e.to === query), [
    template(controls, "READS", query, [15, 19]), template(controls, "WRITES", query, [15, 19]),
  ]);
});

test("CM-IDENTITY / a different mapper for Vue-shaped files cannot activate Vue semantics", () => {
  using p = otherMapper();
  const result = report<GraphReport>(p.dir, "-graph", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  assert.deepEqual(p.transforms().map(t => t.file).sort(), [app, badge]);
  assert.ok(result.edges.some(e => e.kind === "IMPORTS" && e.from === component(app) && e.to === component(badge)));
  assert.deepEqual(result.edges.filter(e => e.kind === "RENDERS"), []);
});

test("CM-SECURITY / disabled Vue mapping cannot infer template dependencies from markup", () => {
  using p = vueProject(files);
  const result = report<GraphReport>(p.path, "-graph");
  assert.ok(result.diagnostics?.some(d => d.code === "TS18068"));
  assert.deepEqual(result.edges.filter(e => e.kind === "RENDERS" || e.evidence.some(s => s.file.endsWith(".vue"))), []);
});

test("CM-GENERATED / Vue helpers and component tags never become application calls", () => {
  const result = calls();
  assert.doesNotMatch(JSON.stringify([graph(), result]), /__VLS_|\.vue\.tsx?\b/);
  const targets = [caption, format, save, record, cart, "function:src/format.ts#fallback"];
  assert.deepEqual(graph().edges.filter(e => e.kind === "CALLS" && !targets.includes(e.to)), []);
  assert.deepEqual(result.calls.filter(c => !targets.includes(c.calleeId)), []);
  // Classify sites independently of resolution. checkCalls rejects unresolved copies of local calls.
  const authored = new Set([
    controls + ":9:15", controls + ":10:16", controls + ":21:47",
    list + ":6:28", list + ":7:15", list + ":7:30", toolbar + ":4:16",
    label + ":4:30", label + ":4:45", card + ":8:15", card + ":9:17", card + ":10:26",
    card + ":11:27", card + ":12:1", card + ":16:38", card + ":17:19", card + ":18:27",
  ]);
  const sites = graph().edges.filter(e => e.kind === "CALLS").flatMap(e => e.evidence);
  for (const s of [...sites, ...result.calls, ...result.unresolvedCalls!]) {
    if (!s.file.endsWith(".vue")) continue;
    const key = [s.file, s.line, s.column].join(":");
    assert.ok(authored.has(key), "Unexpected call at " + key);
  }
});

// Exclude IMPORTS so an ordinary module dependency cannot substitute for a render.
function impact(target: string, ...kinds: DependencyKind[]) {
  const result = observe<Impact>("-impact", "-symbol", target, ...kinds.flatMap(k => ["-edge-kind", k]))();
  assert.deepEqual(result.targetIds, [target]);
  return result.dependents;
}

function checkPath(dependents: Impact["dependents"], ...path: DependencyEdge[]) {
  const id = path[0].from;
  assert.deepEqual(dependents.filter(d => d.id === id), [{ id, distance: path.length, targetId: path.at(-1)!.to, path }]);
}

test("CM-IMPACT / a setup initializer reaches the component and both rendering ancestors", () => {
  const dependents = impact(caption, "CALLS", "READS", "RENDERS");
  const initialise = edge(heading, "CALLS", caption, card, [9, 17]);
  const read = template(card, "READS", heading, [15, 23]);
  checkPath(dependents, initialise);
  checkPath(dependents, read, initialise);
  checkPath(dependents, listCard, read, initialise);
  checkPath(dependents, appList, listCard, read, initialise);
  assert.equal(dependents.length, 4);
});

test("CM-IMPACT / an imported props interface reaches the template and its parents", () => {
  const dependents = impact(cardProps, "TYPE_DEPENDS_ON", "READS", "RENDERS");
  const type = edge(props, "TYPE_DEPENDS_ON", cardProps, card, [8, 27]);
  const read = template(card, "READS", props, [15, 41], [16, 44]);
  checkPath(dependents, type);
  checkPath(dependents, read, type);
  checkPath(dependents, appList, listCard, read, type);
});

test("CM-IMPACT / the composable reaches reactive consumers and only their rendering parent", () => {
  const dependents = impact(cart, "CALLS", "READS", "RENDERS");
  assert.deepEqual(dependents.map(d => d.id).sort(), [items, enabled, count, component(list), component(app)].sort());
  const load = edge(items, "CALLS", cart, list, [6, 28]);
  checkPath(dependents, edge(count, "READS", items, list, [7, 42]), load);
  // Both direct template reads give a shortest route.
  const viaItems = dependents.find(d => d.id === component(list))?.path?.[0].to === items;
  const read = viaItems ? template(list, "READS", items, [11, 27]) : template(list, "READS", enabled, [10, 18]);
  const call = viaItems ? load : edge(enabled, "CALLS", cart, list, [6, 28]);
  checkPath(dependents, read, call);
  checkPath(dependents, appList, read, call);
});

test("CM-IMPACT / the statically importing smoke test is reachable through the application", () => {
  const dependents = impact(caption);
  const smoke = dependents.find(d => d.id === "file:src/App.test.ts");
  assert.equal(smoke?.distance, 5);
  assert.deepEqual(smoke.path?.map(e => e.to), [component(app), component(list), component(card), heading, caption]);
  assert.equal(smoke.path?.[0].kind, "IMPORTS");
  for (const step of smoke.path!.slice(1, 3)) {
    assert.ok([step, ...step.parallelEdges ?? []].some(e => e.kind === "RENDERS"));
  }
});

test("CM-VALUES / a callable setup variable distinguishes event references from optional calls", () => {
  const file = "src/Actions.vue";
  using p = vueProject({
    ...files,
    [file]: `<script setup lang="ts">
const save = () => true
</script>
<template>
  <button @click="save" />
  <button @click="save?.()" />
</template>
`,
  });
  const result = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(result.diagnostics ?? [], []);
  const handler = variable(file, "save");
  assert.deepEqual(result.edges.filter(e => e.to === handler), [
    template(file, "CALLS", handler, [6, 19]),
    template(file, "REFERENCES", handler, [5, 19]),
  ]);
});

test("CM-RENDERS / a registered static tag still renders inside a same-named loop", () => {
  const file = "src/Standard.vue";
  using p = vueProject({
    ...files,
    [file]: `<script lang="ts">
import { defineComponent as create } from "vue"
import Badge from "./Badge.vue"
export default create({ components: { Badge } })
</script>
<template>
  <Badge />
  <section v-for="Badge in [() => null]"><Badge /></section>
  <section v-for="Badge in [() => null]"><component :is="Badge" /></section>
</template>
`,
  });
  const result = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(result.diagnostics?.map(d => [d.file, d.code, d.line, d.column]), [[file, "VUE_DYNAMIC_COMPONENT", 9, 58]]);
  assert.deepEqual(result.edges.filter(e => e.from === component(file) && e.kind === "RENDERS"),
    [renders(file, badge, [7, 4], [8, 43])]);
});

const regressionGraph = observeFiles<GraphReport>(regressionFiles, "-graph");
const regressionCalls = observeFiles<Calls>(regressionFiles, "-calls", "-include-unresolved");

test("CM-CONFIG / compiler control accepts the additional Vue binding fixtures", () => {
  using p = vueProject(regressionFiles);
  const control = runCli(tsc, p.path, ["--runExternalCode", "--pretty", "false"], 60_000);
  assert.equal(control.status, 0, control.stdout + control.stderr);
});

test("CM-IMPACT / an implicit prop read reaches the component and its rendering parent", () => {
  const result = observeFiles<Impact>(regressionFiles, "-impact", "-symbol", cardProps,
    "-edge-kind", "TYPE_DEPENDS_ON", "-edge-kind", "READS", "-edge-kind", "RENDERS")();
  const binding = variable(implicit, "props");
  checkPath(result.dependents, renders(parent, implicit, [4, 12]),
    template(implicit, "READS", binding, [6, 6]),
    edge(binding, "TYPE_DEPENDS_ON", cardProps, implicit, [3, 27]));
  assert.deepEqual(regressionGraph().edges.filter(e => e.to === "property:src/model.ts#CardProps%23item"),
    [template(implicit, "READS", "property:src/model.ts#CardProps%23item", [6, 6])]);
});

test("CM-CALLS / methods and setup expose imported handlers without capturing loop locals", () => {
  for (const file of [methods, setup]) {
    assert.deepEqual(regressionGraph().edges.filter(e => e.from === component(file) && e.to === record), [
      template(file, "CALLS", record, [8, 19], [11, 19]),
      template(file, "REFERENCES", record, [7, 19], [10, 19]),
    ]);
    assert.deepEqual(regressionCalls().calls.filter(c => c.file === file).map(c => [c.callerId, c.calleeId, c.line, c.column]),
      [[component(file), record, 8, 19], [component(file), record, 11, 19]]);
  }
});

test("CM-RENDERS / immutable component aliases resolve but mutable and conditional choices do not", () => {
  assert.deepEqual(regressionGraph().edges.filter(e => e.from === component(aliases) && e.kind === "RENDERS"),
    [renders(aliases, badge, [9, 4], [10, 4])]);
});

test("CM-VALUES / literal bracket calls, references and two-way bindings exclude runtime keys", () => {
  const title = "property:" + bindings + "#Form%23title";
  assert.deepEqual(regressionGraph().edges.filter(e => e.from === component(bindings) && [record, caption, title].includes(e.to)), [
    template(bindings, "CALLS", record, [10, 19]),
    template(bindings, "READS", title, [13, 24]),
    template(bindings, "REFERENCES", record, [11, 19]),
    template(bindings, "WRITES", title, [13, 24]),
  ]);
  assert.deepEqual(regressionCalls().calls.filter(c => c.file === bindings).map(c => [c.calleeId, c.line, c.column]),
    [[record, 10, 19]]);
  assert.deepEqual(regressionCalls().unresolvedCalls?.filter(c => c.file === bindings && c.line >= 10).map(c => c.line), [12]);
});

test("CM-VALUES / shorthand attributes read the same binding as explicit values outside local scopes", () => {
  const title = variable(bindings, "title");
  assert.deepEqual(regressionGraph().edges.filter(e => e.to === title),
    [template(bindings, "READS", title, [14, 9], [15, 16])]);
});

test("CM-IMPACT / direct reads of inline props connect the component without capturing loop locals", () => {
  const binding = variable(inlineProps, "props");
  assert.deepEqual(regressionGraph().edges.filter(e => e.to === binding),
    [template(inlineProps, "READS", binding, [6, 6])]);
  assert.deepEqual(regressionGraph().edges.filter(e => e.from === binding && e.kind === "TYPE_DEPENDS_ON").map(e => e.to),
    ["interface:src/model.ts#Product"]);
});

test("CM-TYPES / rest props own only the types left after explicit destructuring", () => {
  const rest = variable(restProps, "rest");
  const selected = variable(restProps, "selected");
  const edges = regressionGraph().edges.filter(e => e.kind === "TYPE_DEPENDS_ON" && [rest, selected].includes(e.from));
  assert.deepEqual(edges.map(e => [e.from, e.to]), [[rest, "interface:src/model.ts#Product"], [selected, cardProps]]);
  assert.deepEqual(regressionGraph().edges.filter(e => e.to === rest), [template(restProps, "READS", rest, [5, 14])]);
});

test("CM-CALLS / constructors and tags retain local calls and unresolved template sites", () => {
  const priceClass = "class:src/price.ts#Price";
  const tag = "function:src/price.ts#format";
  assert.deepEqual(regressionGraph().edges.filter(e => e.from === component(invocations) && [priceClass, tag].includes(e.to)), [
    template(invocations, "CALLS", priceClass, [5, 6]),
    template(invocations, "CALLS", tag, [6, 6]),
  ]);
  const result = regressionCalls();
  assert.deepEqual(result.calls.filter(c => c.file === invocations).map(c => [c.calleeId, c.line, c.column]),
    [[priceClass, 5, 6], [tag, 6, 6]]);
  assert.deepEqual(result.unresolvedCalls?.filter(c => c.file === invocations).map(c => [c.line, c.column]),
    [[7, 6], [8, 6]]);
});

const expressionFiles = {
  "package.json": files["package.json"], "tsconfig.json": files["tsconfig.json"],
  "src/actions.ts": "export function show() { return true }\nexport function save() { return 1 }",
  [badge]: '<script setup lang="ts">defineSlots<{default?(props:{value?:number}):any}>()</script><template><slot/></template>',
  "src/ui.ts": 'export { default as Badge } from "./Badge.vue"',
  [app]: `<script setup lang="ts">
import { save, show } from "./actions"
import Badge from "./Badge.vue"
const items: {value?: number}[] = [{}]
</script>
<template>
<div v-if="show() &amp;&amp; save()">{{ save() }}</div>
<button @click="save">save()</button>
<div v-if="show() &#38;&#38; save()"/>
</template>`,
  [list]: `<script setup lang="ts">
import { save } from "./actions"
import Badge from "./Badge.vue"
const items: {value?: number}[] = [{}]
</script>
<template>
<div v-for="{value = save()} in items" :key="value">{{value}}</div>
<Badge v-slot="{value = save()}">{{value}}</Badge>
<div v-for="{value: save} in items" :key="save">{{save}}</div>
<Badge v-slot="{value: save}">{{save}}</Badge>
</template>`,
  [card]: `<script setup lang="ts">
import * as UI from "./ui"
const Named = UI.Badge
let Mutable = UI.Badge
</script>
<template><UI.Badge/><Named/><Mutable/></template>`,
};
const action = "function:src/actions.ts#save";
function expressionFixture(file: typeof app | typeof list | typeof card) {
  return Object.fromEntries(Object.entries(expressionFiles).filter(([path]) =>
    !path.endsWith(".vue") || path === badge || path === file));
}

function checkTemplateCalls(file: typeof app | typeof list, ...positions: Position[]) {
  const sources = expressionFixture(file);
  const graph = observeFiles<GraphReport>(sources, "-graph")();
  const edges = graph.edges.filter(e => e.from === component(file) && e.kind === "CALLS" && e.to === action);
  assert.deepEqual(edges, [template(file, "CALLS", action, ...positions)]);
  const sites = observeFiles<Calls>(sources, "-calls")().calls.filter(c => c.file === file && c.calleeId === action);
  sites.sort((a, b) => a.line - b.line || a.column - b.column);
  assert.deepEqual(sites.map(c => [c.line, c.column]), positions);
  return graph;
}

test("CM-CALLS / decoded entities retain original positions and independent expressions", () => {
  const graph = checkTemplateCalls(app, [7, 30], [7, 41], [9, 30]);
  assert.ok(graph.edges.some(e => e.from === component(app) && e.kind === "REFERENCES" && e.to === action));
  assert.ok(graph.edges.some(e => e.kind === "CALLS" && e.to === "function:src/actions.ts#show"));
});

test("CM-CALLS / loop and slot defaults invoke functions without capturing shadowed locals", () => {
  const graph = checkTemplateCalls(list, [7, 22], [8, 25]);
  assert.ok(!graph.edges.some(e => e.from === component(list) && e.to === action && e.kind !== "CALLS"));
  const result = observeFiles<Impact>(expressionFiles, "-impact", "-symbol", action, "-edge-kind", "CALLS")();
  assert.deepEqual(result.dependents.map(d => d.id).sort(), [component(app), component(list)].sort());
});

test("CM-RENDERS / namespace component aliases require immutable bindings", () => {
  const graph = observeFiles<GraphReport>(expressionFixture(card), "-graph")();
  assert.deepEqual(graph.edges.filter(e => e.from === component(card) && e.kind === "RENDERS"),
    [renders(card, badge, [6, 12], [6, 23])]);
});

test("CM-IMPORTS / external scripts resolve local sources and warn for missing targets only", () => {
  using p = vueProject({
    "package.json": files["package.json"], "tsconfig.json": files["tsconfig.json"],
    "src/external.ts": "export default {}",
    [app]: '<script lang="ts" src="./external.ts"></script><template><span/></template>',
    [list]: '<script lang="ts" src="./missing.ts"></script><template><span/></template>',
    [card]: '<script lang="ts" data-src="./external.ts">export default {}</script><template><span/></template>',
  });
  const result = report<GraphReport>(p.path, "-graph", optIn);
  assert.deepEqual(result.edges.filter(e => e.kind === "IMPORTS"), [{
    from: component(app), kind: "IMPORTS", to: component("src/external.ts"),
    evidence: [{ file: app, line: 1, column: 24, import: { specifier: "./external.ts", kind: "runtime", resolution: "typescript" } }],
  }]);
  assert.deepEqual(result.diagnostics?.filter(d => d.code === "VUE_UNSUPPORTED_SCRIPT").map(d => [d.file, d.line, d.column]),
    [[list, 1, 24]]);
  const impact = report<Impact>(p.path, "-impact", "-symbol", "file:src/external.ts", "-edge-kind", "IMPORTS", optIn);
  assert.deepEqual(impact.dependents.map(d => d.id), [component(app)]);
  assert.deepEqual(impact.diagnostics, result.diagnostics);
});

test("CM-IMPORTS / template dynamic imports preserve literal, missing and computed evidence", () => {
  using p = vueProject({
    "tsconfig.json": files["tsconfig.json"],
    "src/other.ts": "export const value = 1;",
    [app]: [
      '<script setup lang="ts">const path = "./other"</script>',
      '<template>',
      '  <button @click="import(path)">computed</button>',
      '  <button @click="import(\'./other\')">literal</button>',
      '  <button @click="import(\'./missing\')">missing</button>',
      '  <button @click="import(\'missing-pkg\')">external</button>',
      '</template>',
    ].join("\n"),
  });
  const { unresolved, callImplementations, ...graph } = report<GraphReport>(p.path, "-graph", optIn, "-include-unresolved");
  assert.ok(Array.isArray(callImplementations));
  assert.deepEqual(graph, report(p.path, "-graph", optIn));
  const owner = { kind: "IMPORTS", file: app, importKind: "dynamic", from: "file:" + app };
  assert.deepEqual(unresolved, [
    { ...owner, line: 3, column: 19, reason: "computed-specifier" },
    { ...owner, line: 5, column: 26, reason: "relative-path", specifier: "./missing" },
    { ...owner, line: 6, column: 26, reason: "unresolved-module", specifier: "missing-pkg" },
  ]);
  assert.deepEqual(graph.edges.filter(edge => edge.kind === "IMPORTS").map(edge => [
    edge.from, edge.to, edge.evidence,
  ]), [
    ["file:" + app, "file:src/missing", [{ file: app, line: 5, column: 26,
      import: { kind: "dynamic", specifier: "./missing", resolution: "relative-path" } }]],
    ["file:" + app, "file:src/other.ts", [{ file: app, line: 4, column: 26,
      import: { kind: "dynamic", specifier: "./other", resolution: "typescript" } }]],
  ]);
  const calls = report<Calls>(p.path, "-calls", optIn, "-include-unresolved");
  assert.deepEqual(calls.unresolvedCalls, []);
});
