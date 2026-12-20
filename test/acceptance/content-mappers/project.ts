import assert from "node:assert/strict";
import { existsSync, mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { fixture } from "../../feasibility/vue/fixture.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

export const root = join(import.meta.dirname, "../../..");
export const cli = join(root, "dist/cli.js");
export const tsc = join(root, "node_modules/typescript/bin/tsc");
export const optIn = "-run-external-code";
export const id = "function:src/money.ts#price";
export const panel = "src/Card.panel";
export const valid = 'import { price } from "./money"\nexport const total = price(42)\n';
export const config = {
  compilerOptions: { strict: true, noEmit: true, types: [], module: "esnext", moduleResolution: "bundler", jsx: "preserve" },
  include: ["src/**/*"], contentMappers: [{ package: "panel-mapper" }],
};

interface Event {
  name: string;
  method: "launch" | "transform";
  file?: string;
  options?: unknown;
}

export function project(files: Record<string, string> = {}) {
  const temp = createTempDirectory("mapper");
  const dir = join(temp.path, "app");
  const log = join(temp.path, "events");
  function installMapper(name: string, extension: string, manifestName = name, version = "1.2.3") {
    writeFixtureFiles(dir, {
      [`node_modules/${name}/package.json`]: JSON.stringify({
        name: manifestName, version,
        typescript: { contentMapper: { exec: ["node", "mapper.mjs", log, name], extensions: [extension] } },
      }),
      [`node_modules/${name}/mapper.mjs`]: readFileSync(join(import.meta.dirname, "mapper.mjs"), "utf8"),
    });
  }
  installMapper("panel-mapper", ".panel");
  installMapper("other-mapper", ".other");
  writeFixtureFiles(dir, {
    ".gitignore": "node_modules/\n",
    "tsconfig.json": JSON.stringify(config),
    "src/money.ts": "export function price(value: number) { return String(value) }\n",
    [panel]: valid + 'export const incorrect: number = "wrong"\n',
    ...files,
  });
  const events = (): Event[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  function transforms() {
    return events().filter(event => event.method === "transform").map(event => ({
      name: event.name, file: relative(dir, event.file!), options: event.options,
    }));
  }
  return { dir, events, transforms, installMapper, [Symbol.dispose]: () => temp[Symbol.dispose]() };
}

export function invoke(dir: string, ...args: string[]) {
  const result = runCli(cli, dir, args, 60_000);
  assert.equal(result.signal, null);
  assert.doesNotMatch(result.stderr, /unknown option|unexpected command|ERR_PARSE_ARGS/iu);
  return result;
}

export function report<T>(dir: string, ...args: string[]): T {
  const result = invoke(dir, ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

export interface Diagnostic { code: string; message: string; file?: string; line?: number; column?: number }
export interface Inspection {
  sourceFiles: string[];
  rootFiles: string[];
  projectReferences: string[];
  diagnostics?: Diagnostic[];
  contentMappers?: {
    package: string; version?: string; status: string;
    mappedSourceCount: number; mappedFiles: string[]; incompleteFiles: string[];
  }[];
}

export function checkMapper(inspection: Inspection, name: string, status: string, mapped: string[], incomplete: string[], version?: string) {
  const entries = inspection.contentMappers?.filter(item => item.package === name);
  assert.ok(entries?.length === 1, "Expected one contentMappers entry for " + name);
  const [entry] = entries;
  assert.equal(entry.status, status);
  if (version) assert.equal(entry.version, version);
  assert.equal(entry.mappedSourceCount, mapped.length);
  assert.deepEqual([...entry.mappedFiles].sort(), [...mapped].sort());
  assert.deepEqual([...entry.incompleteFiles].sort(), [...incomplete].sort());
}

export function vueDependencies() {
  const directory = process.env.METALMARK_VUE_DEPS;
  assert.ok(directory, "Set METALMARK_VUE_DEPS to the trusted M1 dependency directory (see acceptance README)");
  const modules = join(realpathSync(directory), "node_modules");
  const version = (pkg: string): string => JSON.parse(readFileSync(join(modules, pkg, "package.json"), "utf8")).version;
  const versions = { vue: version("vue"), mapper: version("@vue/content-mapper") };
  assert.deepEqual(versions, { vue: "3.5.48", mapper: "4.0.0-alpha.14" });
  assert.equal(realpathSync(join(modules, "typescript")), realpathSync(join(root, "node_modules/typescript")));
  return { directory, versions };
}

export function vueProject(files: Record<string, string> = fixture) {
  const { directory } = vueDependencies();
  const temp = mkdtempDisposableSync(join(directory, "vue-"));
  writeFixtureFiles(temp.path, files);
  return temp;
}
