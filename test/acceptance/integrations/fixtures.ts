import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { output } from "../content-mappers/mapping-project.ts";
import { config, report } from "../content-mappers/project.ts";

const script = 'import {price} from "./money"\n';
const main = script + 'import { ipcMain } from "electron"\nipcMain.handle("quote", () => price(3))\nprice(4)\n';
const template = "{{ price (2) }}";
const component = '<script setup lang="ts">\n' + script + '</script>\n<template>' + template + '</template>';
const mapper = "@vue/content-mapper";
const mixed = component.replace(script, main);
const outputs = {
  ["input:" + component]: output(component, { original: script }, { original: " price " }, "\nexport default {}"),
  ["input:" + mixed]: output(mixed, { original: main }, { original: " price " }, "\nexport default {}"),
};

// Supply only the parser facts for this literal template. No template call exists in the compiler input.
const vue = {
  "src/Quote.vue": component,
  "node_modules/@vue/content-mapper/package.json": JSON.stringify({
    name: mapper, version: "1.0.0", main: "index.cjs",
    typescript: { contentMapper: { exec: ["node", "mapper.mjs", "events", mapper], extensions: [".vue"] } },
  }),
  "node_modules/@vue/content-mapper/mapper.mjs": readFileSync(new URL("../content-mappers/mapper.mjs", import.meta.url), "utf8"),
  "node_modules/@vue/content-mapper/index.cjs": `
    const content = ${JSON.stringify(template)};
    exports.parse = text => ({ errors: [], template: {
      content, lang: "html", offset: text.indexOf(content), element: { start: text.indexOf("<template>"), end: text.length }
    } });
    exports.resolveOptions = () => ({});
    exports.parseTemplate = text => text;
    exports.forEachElementNode = () => [];
    exports.forEachInterpolationNode = text => [{ content: {
      loc: { source: "price (2)", start: { offset: text.indexOf("price (2)") } }
    } }];
  `,
};

const electronTypes = {
  "node_modules/electron/package.json": '{"name":"electron","types":"index.d.ts"}',
  "node_modules/electron/index.d.ts": "export const ipcMain: { handle(channel: string, handler: () => number): void }",
};

const fixtures = {
  typescript: { "src/main.ts": script + "export function quote() { return price(1) }\n" },
  mdx: { "src/Quote.mdx": script + "\n# Quote\n\n{price(2)}\n", "src/Broken.mdx": "# Broken\n\n{\n" },
  vue,
  electron: { ...electronTypes, "src/main.ts": main },
  mixed: { ...vue, ...electronTypes, "src/Quote.vue": mixed },
};

export function writeIntegrationProject(dir: string, name: keyof typeof fixtures) {
  const contentMappers = name === "vue" || name === "mixed" ? [{ package: mapper, options: { outputs } }] : undefined;
  writeFixtureFiles(dir, {
    "tsconfig.json": JSON.stringify({ ...config, contentMappers }),
    "src/money.ts": "export function price(value: number) { return value * 10 }\n",
    ...fixtures[name],
  });
  return { configFile: join(dir, "tsconfig.json"), runExternalCode: !!contentMappers };
}

export function observe(name: keyof typeof fixtures) {
  using dir = createTempDirectory("integrations");
  const fixture = writeIntegrationProject(dir.path, name);
  const flags = fixture.runExternalCode ? ["-run-external-code"] : [];
  function snapshot(command: string) {
    const { configPath, ...data } = report<{ configPath: string }>(dir.path, command, ...flags);
    assert.equal(configPath, fixture.configFile);
    return data;
  }
  return { graph: snapshot("-graph"), calls: snapshot("-calls") };
}
