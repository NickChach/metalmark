// This project is materialised outside the checkout. The probe never runs a mapper from the caller's tsconfig.
export const config = {
  compilerOptions: {
    strict: true, noEmit: true, skipLibCheck: true, target: "ES2022", module: "ESNext",
    moduleResolution: "bundler", jsx: "preserve", types: [],
  },
  contentMappers: [{ package: "@vue/content-mapper", extensions: [".vue"], options: { target: 3.5 } }],
  include: ["src/**/*"],
};

export const malformed = "<template><span></template>";

export const fixture = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "tsconfig.json": JSON.stringify(config),
  "solution.json": JSON.stringify({ files: [], references: [{ path: "./tsconfig.json" }] }),
  "src/main.ts": `import { createApp } from "vue"
import Root from "./App.vue"
createApp(Root).mount("#app")
`,
  "src/model.ts": `export type Price = number
export interface Product { price: Price }
`,
  "src/money.ts": `import type { Price } from "./model"
export function formatPrice(value: Price) { return String(value) }
export function unused(value: Price) { return value }
`,
  "src/useCart.ts": `import { ref } from "vue"
import type { Product } from "./model"
export function useCart() {
  const product = ref<Product>({ price: 42 })
  return { product }
}
`,
  "src/App.vue": `<script setup lang="ts">
import Card from "./ProductCard.vue"
import UnusedCard from "./Unused.vue"
import { useCart } from "./useCart"
const { product } = useCart()
</script>
<template>
  <main><Card :product="product" /></main>
</template>
`,
  "src/ProductCard.vue": `<script lang="ts">
export const currency = "EUR"
</script>
<script setup lang="ts">
import type { Product } from "./model"
import PriceLabel from "./PriceLabel.vue"
import { formatPrice as money } from "./money"
const props = defineProps<{ product: Product }>()
const label = money(props.product.price)
function save() { return money(props.product.price) }
</script>
<template>
  <price-label :text="label" />
  <button @click="save">🛒 {{ money(props.product.price) }}</button>
  <button @click="save()">Save</button>
  <span v-for="money in ['local']" :key="money">{{ money }}</span>
</template>
`,
  "src/PriceLabel.vue": `<script setup lang="ts">
defineProps<{ text: string }>()
</script>
<template><span>{{ text }}</span></template>
`,
  "src/Unused.vue": `<script lang="ts">
import { defineComponent } from "vue"
export default defineComponent({ name: "Unused" })
</script>
<template><div>Unused</div></template>
`,
  "src/Invalid.vue": `<script setup lang="ts">
import { formatPrice } from "./money"
</script>
<template>
  <span>💶 {{ formatPrice("bad") }}</span>
</template>
`,
  "guide.mdx": `import { formatPrice } from "./src/money"

Example: {formatPrice(42)}
`,
  "money.test.mjs": `import assert from "node:assert/strict"
import { test } from "node:test"
import { formatPrice } from "./src/money.ts"
test("formats a price", () => assert.equal(formatPrice(42), "42"))
test("formats zero", () => assert.equal(formatPrice(0), "0"))
`,
};
