import { config as vueConfig, fixture } from "../../feasibility/vue/fixture.ts";
import { mapperConfig } from "./mapping-project.ts";
import { config, panel, project, valid } from "./project.ts";

export const card = "src/Card.vue";
export const suite = "src/money.test.ts";
const nativeTest = {
  "src/runner.d.ts": 'declare module "node:test" { export function test(name: string, body: () => void): void }',
  [suite]: 'import { test } from "node:test"\nimport { price } from "./money"\ntest("money", () => { price(1) })\n',
};
const vue = {
  "package.json": fixture["package.json"],
  "tsconfig.json": fixture["tsconfig.json"],
  [card]: "<template><p>Hello</p></template>",
};

export const typeErrors = {
  ...vue,
  ...nativeTest,
  "src/money.ts": "export function price(value: number) { return String(value) }\n",
  "src/main.ts": 'export const price: number = "wrong"\n',
  [card]: `<script setup lang="ts">
import { price } from "./money"
const cost = price(false)
</script>
<template>
  <span>💶 {{ price("bad") }} {{ price("bad") }}</span>
</template>
`.replaceAll("\n", "\r\n"),
};

export const invalidOption = {
  ...vue,
  "tsconfig.json": JSON.stringify({
    ...vueConfig, contentMappers: [{ ...vueConfig.contentMappers[0], options: { target: 3.5, wrongOption: 1 } }],
  }, null, 2),
};

// Only the mapper sees the incompatible local manifest. The CLI and tsc still run the pinned compiler.
export const incompatibleVue = {
  ...vue,
  "node_modules/typescript/package.json": JSON.stringify({
    name: "typescript", version: "6.0.0", exports: { "./package.json": "./package.json" },
  }),
};

export function sourceErrors(mdxOnly = false) {
  const input = "Hello\r\n💶 wrong and wrong\n";
  const issue = (start: number) => ({ start, length: 5, messageText: "Bad input", code: 2322 });
  const result = {
    text: "// Hello\nexport const total = 0", extension: ".ts", mappings: [[3, 5, 0, 5, 0]],
    // Mapper errors use original offsets, even outside the only copied segment.
    diagnostics: [issue(input.indexOf("wrong")), issue(input.lastIndexOf("wrong")), issue(input.indexOf("wrong"))],
  };
  const settings = mapperConfig({ [input]: result });
  return project({
    [panel]: input,
    "tsconfig.json": mdxOnly ? JSON.stringify({ ...JSON.parse(settings), include: ["src/*.ts"] }) : settings,
    ...(mdxOnly && { "src/guide.mdx": "import { total } from './Card.panel'\n\n{total}\n" }),
  });
}

export const invalidResult = {
  [panel]: "abc",
  // In bounds, but the promised verbatim segment contains different text.
  "tsconfig.json": mapperConfig({
    abc: { text: "export const ghost = 1", extension: ".ts", mappings: [[0, 3, 0, 3, 0]] },
  }),
  "src/Good.panel": valid,
};

export const failedStartup = {
  [panel]: valid,
  "node_modules/panel-mapper/mapper.mjs": "process.exit(22)\n",
};

export function copiedStatements(coverage: "full" | "import only" | "missing body" | "supplemental") {
  const header = 'import { price } from "./money"\n';
  const text = header + "export function total() { return price(42) }\n";
  const original = coverage === "full" ? text + "// " + text.slice(header.length) : text;
  const length = coverage === "full" ? text.length : coverage === "missing body" ? text.indexOf("return") : header.length;
  const output = {
    text, extension: ".ts", mappings: [[0, length, 0, length, 0]],
    ...(coverage === "supplemental" && {
      supplemental: [{ text, extension: ".ts", mappings: [[0, text.length, 0, text.length, 0]] }],
    }),
  };
  return project({
    ...nativeTest, [panel]: original,
    "src/card.test.ts": 'import { test } from "node:test"\nimport { total } from "./Card.panel"\ntest("total", () => { total() })\n',
    "tsconfig.json": mapperConfig({ [original]: output }),
  });
}

export function coverageProject(mode: "native" | "disabled" | "crash" | "missing mappings" | "unavailable") {
  const settings = {
    native: JSON.stringify({ compilerOptions: config.compilerOptions, include: config.include }),
    disabled: JSON.stringify(config),
    crash: JSON.stringify({ ...config, contentMappers: [{ package: "panel-mapper", options: { crash: true } }] }),
    "missing mappings": mapperConfig({ [valid]: { text: valid, extension: ".ts", mappings: [] } }),
    unavailable: JSON.stringify({ ...config, contentMappers: [{ package: "missing-mapper", extensions: [".panel"] }] }),
  };
  return project({ ...nativeTest, [panel]: valid, "tsconfig.json": settings[mode] });
}
