import { SpanMapKind } from "typescript/ast";
import { config } from "../../feasibility/vue/fixture.ts";
import { mapperConfig } from "./mapping-project.ts";
import { project } from "./project.ts";

export const app = "src/App.vue";
export const list = "src/ProductList.vue";
export const card = "src/ProductCard.vue";
export const label = "src/PriceLabel.vue";
export const toolbar = "src/Toolbar.vue";
export const controls = "src/Controls.vue";
export const badge = "src/Badge.vue";
export const unused = "src/Unused.vue";

export const files: Record<string, string> = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "tsconfig.json": JSON.stringify(config),
  "src/runner.d.ts": 'declare module "node:test" { export function test(name: string, body: () => void): void }',
  "src/App.test.ts": `import { test } from "node:test"
import { createApp } from "vue"
import App from "./App.vue"
test("creates the app", () => { createApp(App) })
`,
  "src/model.ts": `export interface Product { price: number }
export interface CardProps { item: Product }
`,
  "src/format.ts": `export function formatPrice(value: number) { return String(value) }
export function caption() { return "Price" }
export function fallback() { return "EUR" }
export function record() {}
`,
  "src/useCart.ts": `import { ref } from "vue"
import type { Product } from "./model"
export function useCart() {
  const items = ref<Product[]>([{ price: 42 }])
  const enabled = ref(true)
  return { items, enabled }
}
`,
  [app]: `<script setup lang="ts">
import ProductList from "./ProductList.vue"
import Toolbar from "./Toolbar.vue"
</script>
<template>
  <main><ProductList /><Toolbar /></main>
</template>
`,
  [list]: `<script setup lang="ts">
import { computed } from "vue"
import Card from "./ProductCard.vue"
import { useCart as loadCart } from "./useCart"
import { formatPrice } from "./format"
const { items, enabled } = loadCart()
const count = computed(() => formatPrice(items.value.length))
</script>
<template>
  <section v-if="enabled" :title="count">
    <Card v-for="entry in items" :key="entry.price" :item="entry" />
  </section>
</template>
`,
  [card]: `<script lang="ts">
export const currency = "EUR"
</script>
<script setup lang="ts">
import PriceLabel from "./PriceLabel.vue"
import type { CardProps as Props } from "./model"
import { formatPrice as money, caption, record } from "./format"
const props = defineProps<Props>()
const heading = caption()
function saveProduct() { record() }
class Tracker { track() { record() } }
record()
</script>
<template>
  <price-label :text="heading" :amount="props.item.price" />
  <button @click="saveProduct">🛒 {{ money(props.item.price) }}</button>
  <button @click="saveProduct()">Save</button>
  <span>{{ currency }} {{ money(0) }}</span>
  <span v-for="money in ['local']" :key="money">{{ money }}</span>
</template>
`,
  [label]: `<script setup lang="ts">
import { fallback } from "./format"
import type { Product as Entry } from "./model"
const { text, amount, unit = fallback() } = defineProps<{ text: string, amount: Entry["price"], unit?: string }>()
</script>
<template><span>{{ text }} {{ amount }} {{ unit }}</span></template>
`,
  "src/widgets.ts": `export { default as Notice } from "./Badge.vue"
export { default as Bar } from "./Toolbar.vue"
`,
  [badge]: `<template><strong>New</strong></template>
`,
  [toolbar]: `<script lang="ts">
import { defineComponent } from "vue"
import Badge from "./Badge.vue"
export default defineComponent({ components: { LocalBadge: Badge } })
</script>
<template><LocalBadge /></template>
`,
  [unused]: `<template><div>Unused</div></template>
`,
  [controls]: `<script setup lang="ts">
import { ref } from "vue"
import * as UI from "./widgets"
import { Bar as Tools } from "./widgets"
import Unused from "./Unused.vue"
import Badge from "./Badge.vue"
import Toolbar from "./Toolbar.vue"
import { record } from "./format"
const query = ref("")
const active = ref(true)
</script>
<template>
  <UI.Notice></UI.Notice>
  <Tools /><Tools />
  <input v-model="query" />
  <div title="Unused">Badge &lt;Toolbar /&gt;</div>
  <!-- <Unused /> {{ record() }} -->
  <span>Toolbar</span>
  <span v-if="active" />
  <section v-for="Badge in [() => null]"><Badge /></section>
  <button v-for="record in [() => 1]" @click="record()">Local</button>
</template>
`,
};

// Keep the runtime choice out of cases that require complete, diagnostic-free analysis.
export const dynamicFiles = {
  ...files,
  [controls]: files[controls].replace('<span v-if="active" />', '<component :is="active ? Badge : Toolbar" />'),
};

// Keep the intentional unresolved tag out of the clean application's diagnostics.
export const unknown = "src/Unknown.vue";
export const unresolvedFiles = {
  "package.json": files["package.json"],
  "tsconfig.json": files["tsconfig.json"],
  [badge]: files[badge],
  [unknown]: `<script setup lang="ts">
import Badge from "./Badge.vue"
</script>
<template><Badge /><MissingGlobal /></template>
`,
};

// The extension, markup and a resolved binding are insufficient without the Vue mapper.
export function otherMapper() {
  const script = 'import Badge from "./Badge.vue"\n';
  const source = '<script setup lang="ts">\n' + script + '</script>\n<template><Badge /></template>';
  const p = project({
    [app]: source,
    [badge]: files[badge],
    "tsconfig.json": mapperConfig({
      [source]: {
        text: script + "Badge", extension: ".ts",
        mappings: [[0, script.length, source.indexOf(script), script.length, SpanMapKind.Verbatim],
          [script.length, 5, source.lastIndexOf("Badge"), 5, SpanMapKind.Verbatim]],
      },
      [files[badge]]: { text: "export default {}", extension: ".ts", mappings: [] },
    }),
  });
  p.installMapper("panel-mapper", ".vue");
  return p;
}

export const inlineProps = "src/InlineProps.vue";
export const restProps = "src/RestProps.vue";
export const invocations = "src/Invocations.vue";
export const implicit = "src/Implicit.vue";
export const parent = "src/Parent.vue";
export const methods = "src/Methods.vue";
export const setup = "src/Setup.vue";
export const aliases = "src/Aliases.vue";
export const bindings = "src/Bindings.vue";

function handlerComponent(options: string) {
  return `<script lang="ts">
import { defineComponent } from "vue"
import { record as save } from "./format"
export default defineComponent({ ${options} })
</script>
<template>
  <button @click="save" />
  <button @click="save()" />
  <button v-for="save in [() => 0]" @click="save()" />
  <button @click="submit" />
  <button @click="submit()" />
</template>
`;
}

export const regressionFiles = {
  "package.json": files["package.json"],
  "tsconfig.json": files["tsconfig.json"],
  "src/format.ts": files["src/format.ts"],
  "src/model.ts": files["src/model.ts"],
  [badge]: files[badge],
  [inlineProps]: `<script setup lang="ts">
import type { Product } from "./model"
const props = defineProps<{ item: Product }>()
</script>
<template>
  {{ item.price }}
  <span v-for="item in [{ price: 0 }]">{{ item.price }}</span>
</template>
`,
  [restProps]: `<script setup lang="ts">
import type { CardProps, Product } from "./model"
const { card: selected, ...rest } = defineProps<{ card: CardProps, item: Product }>()
</script>
<template>{{ rest.item.price }}</template>
`,
  "src/price.ts": `export class Price { constructor(public amount: number) {} }
export function format(parts: TemplateStringsArray) { return parts[0] }
`,
  [invocations]: `<script setup lang="ts">
import { Price, format } from "./price"
</script>
<template>
  {{ new Price(1) }}
  {{ format\`price\` }}
  {{ new Date() }}
  {{ String.raw\`price\` }}
</template>
`,
  [implicit]: `<script setup lang="ts">
import type { CardProps } from "./model"
const props = defineProps<CardProps>()
</script>
<template>
  {{ item.price }}
  <span v-for="item in [{ price: 0 }]">{{ item.price }}</span>
</template>
`,
  [parent]: `<script setup lang="ts">
import Implicit from "./Implicit.vue"
</script>
<template><Implicit :item="{ price: 1 }" /></template>
`,
  [methods]: handlerComponent("methods: { save, submit: save }"),
  [setup]: handlerComponent("setup() { return { save, submit: save } }"),
  [aliases]: `<script setup lang="ts">
import Badge from "./Badge.vue"
const Alias = Badge
const Chained = Alias
let Mutable = Badge
const Choice = Math.random() ? Badge : () => null
</script>
<template>
  <Alias />
  <Chained />
  <Mutable />
  <Choice />
</template>
`,
  [bindings]: `<script setup lang="ts">
import { ref } from "vue"
import * as tools from "./format"
interface Form { title: string }
const form = ref<Form>({ title: "" })
const title = ref("hello")
const key = Math.random() ? "record" : "caption"
</script>
<template>
  <button @click="tools['record']()" />
  <button @click="tools['record']" />
  <button @click="tools[key]()" />
  <input v-model="form['title']" />
  <div :title />
  <div :title="title" />
  <div v-for="title in ['local']" :title />
</template>
`,
};
