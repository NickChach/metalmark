import assert from "node:assert/strict";
import { SpanMapKind } from "typescript/ast";
import { config as vueConfig } from "../../feasibility/vue/fixture.ts";
import { mapperConfig } from "./mapping-project.ts";
import { panel, project, vueProject } from "./project.ts";

export const card = "src/components/ProductCard.vue";
export const utility = "src/money.ts";
export const money = "export function price(value: number) { return String(value) }\n";
export const vueFiles = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "tsconfig.json": JSON.stringify(vueConfig),
  [utility]: money + "export {}\n",
  "src/model.ts": "export interface Product { price: number }\n",
  [card]: `<script lang="ts">
import { price as format } from "../money"
import type { Product } from "../model"
export function quote(item: Product) {
  return format(item.price)
}
</script>
<script setup lang="ts">
interface Props { item: Product }
function calculatePrice(item: Product) {
  return format(item.price)
}
const total = calculatePrice({ price: 42 })
</script>
`,
  "src/checkout.ts": `import { quote } from "./components/ProductCard.vue"
export function checkout() { return quote({ price: 1 }) }
`,
  "src/Preview.vue": `<script setup lang="ts">
import { price as format } from "./money"
function preview(format: (x: number) => string) {
  return format(1)
}
const label = String(2)
</script>
`,
};

export function vueScripts() {
  const temp = vueProject(vueFiles);
  return { dir: temp.path, [Symbol.dispose]: () => temp[Symbol.dispose]() };
}

// Only the script is verbatim. Prefixes and suffixes are compiler-only, including
// valid calls and declarations which the checker can resolve without diagnostics.
function projection(document: string, script: string, prefix: string, suffix = "", extension = ".ts") {
  const start = document.indexOf(script);
  assert.ok(start >= 0 && start === document.lastIndexOf(script), "Expected one copy of " + script);
  return {
    text: prefix + script + suffix, extension,
    mappings: [[prefix.length, script.length, start, script.length, SpanMapKind.Verbatim]],
  };
}

export const suite = "src/checkout.test.panel";
const entry = `import { price } from "./money"
export function checkout() {
  return price(42)
}
`;
const testScript = `import { test } from "node:test"
import { checkout } from "./Card.panel"
test("checkout", () => checkout())
`;
const original = "<panel>\n<script>\n" + entry + "</script>\n</panel>";
export const moved = "\n\n" + original;
export const edited = original.replace("price(42)", "price(43)");
const testDocument = "<tests>\n" + testScript + "</tests>";

export function consumerProject() {
  const main = projection(original, entry, "function generatedOnly() { return price(0) }\n");
  const extra = projection(original, "price(42)", 'import { price } from "./money"\n');
  return project({
    [panel]: original,
    [suite]: testDocument,
    [utility]: money,
    "tsconfig.json": mapperConfig({
      [original]: { ...main, supplemental: [extra] },
      [moved]: projection(moved, entry, "function regenerated() { return price(9) }\n"),
      [edited]: projection(edited, entry.replace("price(42)", "price(43)"), "function generatedOnly() { return price(0) }\n"),
      [testDocument]: projection(testDocument, testScript, 'import { price } from "./money"\n\n',
        'test("generated", () => price(8))\n'),
    }),
    "src/runner.d.ts": 'declare module "node:test" { export function test(name: string, body: () => void): void }',
    "src/unrelated.test.ts": 'import { test } from "node:test"\nfunction other() {}\ntest("other", () => other())\n',
  });
}

const relationships = `import { Base, Badge, state, type Contract } from "./model"
import { price } from "./money"
import { ipcMain, ipcRenderer } from "electron"
import { retry } from "./loop"
export class Offer extends Base implements Contract {}
export const callback = price
export function update() {
  state.amount = state.amount + 1
}
export function render() { return <Badge /> }
export function request() { return ipcRenderer.invoke("quote") }
ipcMain.handle("quote", () => price(2))
export function repeat(n: number): number { return n ? retry(n - 1) : 0 }
`;

export function collectorProject() {
  const document = "<panel>\n\n" + relationships + "</panel>";
  const prefix = 'import { Ghost } from "./model"\n';
  const suffix = `function phantom() { return <Ghost /> }
ipcMain.handle("hidden", () => price(0))
function recursive(): void { recursive() }
`;
  return project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: projection(document, relationships, prefix, suffix, ".tsx") }),
    "src/model.ts": `export class Base {}
export interface Contract {}
export const state = { amount: 0 }
export function Badge() { return null }
export function Ghost() { return null }
`,
    "src/loop.ts": `import { repeat } from "./Card.panel"
export function retry(n: number): number { return repeat(n) }
`,
    "node_modules/electron/package.json": '{"name":"electron","types":"index.d.ts"}',
    "node_modules/electron/index.d.ts": `export const ipcMain: { handle(channel: string, fn: () => unknown): void }
export const ipcRenderer: { invoke(channel: string): Promise<unknown> }
`,
  });
}

export function splitHandlerProject() {
  const first = 'ipcMain.on("sync", () => price(1))';
  const second = 'ipcMain.on("sync", () => tax(2))';
  const document = first + "\n" + second;
  const prefix = 'import { ipcMain } from "electron"\nimport { price } from "./money"\nimport { tax } from "./tax"\n';
  // The compiler sees the second registration first, then repeats it in a supplemental output.
  return project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: {
      ...projection(document, second, prefix),
      supplemental: [projection(document, first, prefix), projection(document, second, prefix)],
    } }),
    "src/tax.ts": "export function tax(n: number) { return n }",
    "node_modules/electron/index.d.ts": "export const ipcMain: { on(channel: string, fn: () => void): void }",
  });
}

export function hiddenTargetProject() {
  const script = "export const result = choose(1)";
  const prefix = 'import { price } from "./money"\nlet choose = price\nexport default function generated() {}\n';
  return project({
    [panel]: script,
    "tsconfig.json": mapperConfig({ [script]: {
      ...projection(script, script, prefix),
      supplemental: [projection(script, "choose(1)", prefix)],
    } }),
    "src/consumer.ts": 'import component from "./Card.panel"\ncomponent()',
  });
}

export function helperProject() {
  const script = `export function direct() { return price(1) }
export function uncertain() { return choose(2) }
export const receipt = issue()
export const amount = 42
`;
  const sale = "export function sale(n: number) { return tax(n) }\n";
  const document = "<panel>\n" + script + sale + "</panel>";
  const prefix = `import { price as sourcePrice } from "./money"
import { tax } from "./tax"
const price = sourcePrice
declare const flag: boolean
const choose = flag ? sourcePrice : tax
interface InternalReceipt { value: number }
declare function issue(): InternalReceipt
`;
  return project({
    [panel]: document,
    "src/tax.ts": "export function tax(n: number) { return String(n) }",
    "tsconfig.json": mapperConfig({ [document]: {
      ...projection(document, script, prefix),
      supplemental: [projection(document, sale, 'import { tax } from "./tax"\n')],
    } }),
  });
}

export function wrappedProject() {
  const script = `function quote() {
  const local = forward(1)
  return local
}
const total = quote()
const callback = forward
const uncertain = mutable(2)
`;
  const document = "<script>\n" + script + "</script>";
  const prefix = `import { price } from "./money"
function quote() { return price(0) }
const first = price
const forward = (first)
let mutable = price
function setup() {
`;
  return project({
    [panel]: document,
    "tsconfig.json": mapperConfig({ [document]: projection(document, script, prefix, "}\nquote()\n") }),
  });
}

export function inferredProject() {
  const script = `export const label = "InternalReceipt"
export const receipt = issue()
export function display(item = issue()) { return item }
export const wrap = [issue()]
export const cb = (issue: string) => issue
`;
  const prefix = "export interface InternalReceipt { value: number }\ndeclare function issue(): InternalReceipt\n";
  return project({
    [panel]: script,
    "tsconfig.json": mapperConfig({ [script]: projection(script, script, prefix) }),
    "src/util.ts": `import { receipt, display } from "./Card.panel"
export const other = receipt
export const callback = display
`,
  });
}

export function scopedScripts() {
  const temp = vueProject({
    "tsconfig.json": JSON.stringify(vueConfig),
    "package.json": vueFiles["package.json"],
    [utility]: `export function first() { return 1 }
export function second() { return 2 }
export const state = { count: 0 }
export function use(fn: () => number) { return fn() }
`,
    "src/Both.vue": `<script lang="ts">
import { first, second, state, use } from "./money"
export function measure(): number
export function measure() { return first() }
export const amount = measure()
</script>
<script setup lang="ts">
function measure() { return second() }
const amount = measure()
state.count++;
[first].forEach(use)
</script>
`,
    "src/main.ts": 'import { measure } from "./Both.vue"\nexport const total = measure()',
  });
  return { dir: temp.path, [Symbol.dispose]: () => temp[Symbol.dispose]() };
}

// Only the operand is repeated. The test, assignment and JSX syntax exist solely in the compiler.
export function copiedOperandsProject() {
  const script = `import { price } from "./money"
import { state, Badge } from "./model"
export const total = price(1)
export const selected = state.count
export const component = Badge
`;
  const imports = 'import { state, Badge } from "./model"\n';
  return project({
    [panel]: script,
    "tsconfig.json": mapperConfig({ [script]: {
      ...projection(script, script, ""),
      supplemental: [
        projection(script, "price(1)", 'import { price } from "./money"\nimport { test } from "node:test"\ntest("generated", () => ', ")"),
        projection(script, "state.count", imports, " = 1"),
        projection(script, "Badge\n", imports + "<", "/>", ".tsx"),
      ],
    } }),
    "src/model.ts": "export const state = { count: 0 }\nexport function Badge() { return null }",
    "src/runner.d.ts": 'declare module "node:test" { export function test(name: string, callback: () => void): void }',
  });
}

export function anonymousTypesProject() {
  const script = `export const select = pick
export const data = create()
export function pass(cb = pick) { return cb }
export function render(input = create()) { return input }
export const local = (__internal: string) => __internal
export const authored = { __internal: 1 }
`;
  const prefix = "declare function pick(__internal: string): string\ndeclare function create(): { __internal: number }\n";
  return project({
    [panel]: script,
    "tsconfig.json": mapperConfig({ [script]: projection(script, script, prefix) }),
    "src/consumer.ts": 'import { select, data } from "./Card.panel"\nexport const cb = select\nexport const value = data',
  });
}

export function supplementalCallsProject() {
  const script = `import { price } from "./money"
export const total = price(1)
export const subtotal = price(2)`;
  return project({
    [panel]: script,
    "src/tax.ts": "export function tax(n: number) { return n }",
    "tsconfig.json": mapperConfig({
      [script]: {
        ...projection(script, script, ""),
        supplemental: [
          projection(script, "price(1)", 'import { tax as price } from "./tax"\n'),
          projection(script, "price(2)", 'import { price } from "./money"\n'),
        ],
      },
    }),
  });
}

export function heritageProject() {
  const header = 'import { Base, Shape } from "./base"\nexport class C';
  const fields = header + " { field = Base; prop?: Shape }";
  const authored = header + " extends Base implements Shape {}";
  return project({
    [panel]: fields, "src/Derived.panel": authored,
    "src/base.ts": "export class Base {}\nexport interface Shape {}",
    "tsconfig.json": mapperConfig({
      [authored]: projection(authored, authored, ""),
      [fields]: {
        ...projection(fields, fields, ""),
        supplemental: [{
          text: authored, extension: ".ts",
          mappings: [header, "Base", "Shape"].map(s =>
            [authored.lastIndexOf(s), s.length, fields.lastIndexOf(s), s.length, SpanMapKind.Verbatim]),
        }],
      },
    }),
  });
}

export function printedTypesProject() {
  const script = `export const getter = read()
export const setter = write()
export const tuple = pair()
export const originalGetter = { get key() { return 1 } }
export const originalSetter = { set key(value: number) {} }
export const originalTuple = null! as [label: string]`;
  const prefix = `function read() { return { get key() { return 1 } } }
function write() { return { set key(value: number) {} } }
function pair() { return null! as [label: string] }
`;
  return project({
    [panel]: script,
    "tsconfig.json": mapperConfig({ [script]: projection(script, script, prefix) }),
  });
}
