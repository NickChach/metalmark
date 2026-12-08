import {
  existsSync, mkdtempDisposableSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTypeScriptExperimentSession } from "../../src/experiments/typescript-experiments.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

const compilerOptions = { strict: true, module: "esnext", moduleResolution: "bundler", lib: ["es2022"], types: [] };
const config = JSON.stringify({ compilerOptions, include: ["src/**/*.ts"] });

test("a hypothetical return type change checks unchanged callers without writing either file", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const service = [
    "export interface User { name: string }",
    'export function getUser(): User { return { name: "Ada" }; }',
  ].join("\n");
  const caller = 'import { getUser } from "./user";\nconst user = getUser();\nexport const name = user.name;\n';
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config,
    "src/user.ts": service,
    "src/caller.ts": caller,
  });

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const experiment = analyzeExperiment({
    files: new Map([["src/user.ts", service.replace("getUser(): User", "getUser(): User | null")]]),
  });

  expect(baseline.diagnostics).toBeUndefined();
  expect(experiment.diagnostics).toEqual([
    expect.objectContaining({ code: "TS18047", file: "src/caller.ts", line: 3 }),
  ]);
  expect(readFileSync(join(fixture.path, "src/user.ts"))).toEqual(Buffer.from(service));
  expect(readFileSync(join(fixture.path, "src/caller.ts"))).toEqual(Buffer.from(caller));
});

test("a move into a new directory changes glob discovery and import resolution", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const oldPath = "src/user.ts";
  const newPath = "src/services/accounts/user.ts";
  const service = 'export function getUser() { return { name: "Ada" }; }';
  const caller = 'import { getUser } from "./user";\nexport function name() { return getUser().name; }';
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config,
    [oldPath]: service,
    "src/caller.ts": caller,
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const removedPaths = new Set([oldPath]);
  const moved = analyzeExperiment({ files: new Map([[newPath, service]]), removedPaths });
  const updated = analyzeExperiment({
    files: new Map([[newPath, service], ["src/caller.ts", caller.replace("./user", "./services/accounts/user")]]),
    removedPaths,
  });

  expect(baseline.rootFiles).toEqual(["src/caller.ts", oldPath]);
  expect(baseline.diagnostics).toBeUndefined();
  for (const result of [moved, updated]) {
    expect(result.rootFiles).toEqual(["src/caller.ts", newPath]);
    expect(result.sourceFiles).toEqual(result.rootFiles);
    expect(result.nodes.some(node => "file" in node && node.file === oldPath)).toBe(false);
  }
  expect(moved.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2307", file: "src/caller.ts", message: expect.stringContaining("./user") }),
  ]);
  expect(updated.diagnostics).toBeUndefined();
  expect(updated.edges).toContainEqual(expect.objectContaining({
    from: "function:src/caller.ts#name",
    kind: "CALLS",
    to: `function:${newPath}#getUser`,
  }));
  expect(readFileSync(join(fixture.path, oldPath), "utf8")).toBe(service);
  expect(readFileSync(join(fixture.path, "src/caller.ts"), "utf8")).toBe(caller);
  expect(existsSync(join(fixture.path, "src/services"))).toBe(false);
});

test("experiments with different edits to the same file share only the disk baseline", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config,
    "src/value.ts": "export const diskValue = 1;",
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const first = analyzeExperiment({
    files: new Map([["src/value.ts", "export const firstValue = 2;"]]),
  });
  const second = analyzeExperiment({
    files: new Map([[join(fixture.path, "src/value.ts"), "export const secondValue = 3;"]]),
  });

  expect(first.nodes.map(({ name }) => name)).toEqual(["firstValue"]);
  expect(second.nodes.map(({ name }) => name)).toEqual(["secondValue"]);
  expect(baseline.nodes.map(({ name }) => name)).toEqual(["diskValue"]);
  expect(analyzeExperiment({})).toEqual(baseline);
});

test.each(["src/lib/value.ts", "src/alias/value.ts"])("an edit to %s reaches direct and symlinked imports", path => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  const source = "export const value = 1;";
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, files: ["src/main.ts"] }),
    "src/lib/value.ts": source,
    "src/main.ts": [
      'import { value as direct } from "./lib/value";',
      'import { value as alias } from "./alias/value";',
      "export const a: number = direct;",
      "export const b: number = alias;",
    ].join("\n"),
  });
  symlinkSync(join(fixture.path, "src/lib"), join(fixture.path, "src/alias"), "junction");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  const result = analyzeExperiment({ files: new Map([[path, 'export const value = "changed";']]) });

  expect(baseline.diagnostics).toBeUndefined();
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2322", file: "src/main.ts", line: 3 }),
    expect.objectContaining({ code: "TS2322", file: "src/main.ts", line: 4 }),
  ]);
  expect(readFileSync(join(fixture.path, "src/lib/value.ts"), "utf8")).toBe(source);
});

test.each(["lib", "alias"])("a move through %s affects direct and symlinked imports", directory => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  const imports = (path: string) => [
    `import { value as direct } from "./lib/${path}";`,
    `import { value as alias } from "./alias/${path}";`,
    "export const total = direct + alias;",
  ].join("\n");
  const source = "export const value = 1;";
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, files: ["entry.ts"] }),
    "lib/old.ts": source,
    "entry.ts": imports("old"),
  });
  symlinkSync(join(fixture.path, "lib"), join(fixture.path, "alias"), "junction");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  const move = {
    removedPaths: new Set([`${directory}/old.ts`]),
    files: new Map([[`${directory}/new/value.ts`, source]]),
  };
  expect(baseline.diagnostics).toBeUndefined();
  const removed = analyzeExperiment(move);
  expect(removed.sourceFiles).toEqual(["entry.ts"]);
  expect(removed.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2307", line: 1 }),
    expect.objectContaining({ code: "TS2307", line: 2 }),
  ]);
  const moved = analyzeExperiment({ ...move, files: new Map([...move.files, ["entry.ts", imports("new/value")]]) });
  expect(moved.diagnostics).toBeUndefined();
  expect(moved.sourceFiles).toEqual(["alias/new/value.ts", "entry.ts", "lib/new/value.ts"]);
  expect(existsSync(join(fixture.path, "lib/new"))).toBe(false);
  expect(readFileSync(join(fixture.path, "lib/old.ts"), "utf8")).toBe(source);
});

test("glob discovery sees virtual files below a directory symlink", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, include: ["alias/**/*.ts"] }),
    "lib/old.ts": "export const old = 1;",
  });
  symlinkSync(join(fixture.path, "lib"), join(fixture.path, "alias"), "junction");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.rootFiles).toEqual(["alias/old.ts"]);
  const result = analyzeExperiment({
    removedPaths: new Set(["lib/old.ts"]),
    files: new Map([["lib/nested/new.ts", "export const added = 1;"]]),
  });
  expect(result.diagnostics).toBeUndefined();
  expect(result.rootFiles).toEqual(["alias/nested/new.ts"]);
});

test.each([
  { kind: "file", link: "alias.ts", target: "generated.ts", file: "generated.ts", imported: "alias.ts", specifier: "./alias" },
  { kind: "junction", link: "alias", target: "generated", file: "generated/value.ts", imported: "alias/value.ts", specifier: "./alias/value" },
] as const)("a virtual addition makes a dangling $kind symlink visible", ({ kind, link, target, file, imported, specifier }) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, include: ["entry.ts", kind === "file" ? "alias*.ts" : "alias/**/*.ts"] }),
    "entry.ts": `export { value } from "${specifier}";`,
  });
  symlinkSync(join(fixture.path, target), join(fixture.path, link), kind);

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.rootFiles).toEqual(["entry.ts"]);
  expect(baseline.diagnostics).toEqual([expect.objectContaining({ code: "TS2307", file: "entry.ts" })]);

  const result = analyzeExperiment({ files: new Map([[file, "export const value = 1;"]]) });
  expect(result.diagnostics).toBeUndefined();
  expect(result.rootFiles).toEqual([imported, "entry.ts"]);
  expect(result.sourceFiles).toEqual([imported, "entry.ts"]);
  expect(existsSync(join(fixture.path, target))).toBe(false);
  expect(analyzeExperiment({})).toEqual(baseline);
});

test("deleting a file symlink leaves edits to its target accessible", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, files: ["entry.ts"] }),
    "lib/value.ts": "export const value = 1;",
    "entry.ts": [
      'import { value } from "./lib/value";',
      'import { value as linked } from "./alias/link";',
      "export const total = value + linked;",
    ].join("\n"),
  });
  symlinkSync(join(fixture.path, "lib"), join(fixture.path, "alias"), "junction");
  symlinkSync(join(fixture.path, "lib/value.ts"), join(fixture.path, "lib/link.ts"));

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.diagnostics).toBeUndefined();
  const result = analyzeExperiment({
    removedPaths: new Set(["lib/link.ts"]),
    files: new Map([["lib/value.ts", "export const added = 1;"]]),
  });
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2305", line: 1 }),
    expect.objectContaining({ code: "TS2307", line: 2 }),
  ]);
});

test.each(["file", "directory"])("removing an intermediate %s symlink breaks only imports through the chain", kind => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  const throughChain = kind === "file" ? "./first" : "./first/value";
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, files: ["entry.ts"] }),
    "entry.ts": [
      'import { value } from "./lib/value";',
      `import { value as linked } from "${throughChain}";`,
      "export const total = value + linked;",
    ].join("\n"),
    "lib/value.ts": "export const value = 1;",
  });
  const second = kind === "file" ? "second.ts" : "second";
  if (kind === "file") {
    symlinkSync("lib/value.ts", join(fixture.path, second), "file");
    symlinkSync(second, join(fixture.path, "first.ts"), "file");
  } else {
    symlinkSync(join(fixture.path, "lib"), join(fixture.path, second), "junction");
    symlinkSync(join(fixture.path, second), join(fixture.path, "first"), "junction");
  }

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.diagnostics).toBeUndefined();
  const result = analyzeExperiment({
    removedPaths: new Set([second]),
    files: new Map([["lib/value.ts", "export const value = 9;"]]),
  });
  expect(result.sourceFiles).toEqual(["entry.ts", "lib/value.ts"]);
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2307", file: "entry.ts", line: 2 }),
  ]);
  expect(result.nodes).toContainEqual(expect.objectContaining({ id: "variable:lib/value.ts#value", inferredType: "9" }));
});

test("a retargeted symlink invalidates a baseline before its first import", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  const link = join(fixture.path, "lib/value.ts");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config,
    "src/entry.ts": "export const initial = 1;",
    "lib/original.ts": "export const value = 1;",
    "lib/replacement.ts": 'export const value = "replacement";',
  });
  symlinkSync(join(fixture.path, "lib/original.ts"), link);

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.sourceFiles).toEqual(["src/entry.ts"]);
  unlinkSync(link);
  symlinkSync(join(fixture.path, "lib/replacement.ts"), link);

  expect(() => analyzeExperiment({
    files: new Map([["src/entry.ts", 'export { value } from "../lib/value";']]),
  })).toThrow(/baseline changed on disk.*lib[\\/]value\.ts/);
});

test("retargeting an intermediate symlink invalidates the first lookup through its chain", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  const intermediate = join(fixture.path, "lib/links/second.ts");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config,
    "src/entry.ts": "export const initial = 1;",
    "lib/original.ts": "export const value = 1;",
    "lib/replacement.ts": 'export const value = "replacement";',
    "lib/links/.keep": "",
  });
  symlinkSync("../original.ts", intermediate, "file");
  symlinkSync("links/second.ts", join(fixture.path, "lib/first.ts"), "file");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.sourceFiles).toEqual(["src/entry.ts"]);
  unlinkSync(intermediate);
  symlinkSync("../replacement.ts", intermediate, "file");

  expect(() => analyzeExperiment({
    files: new Map([["src/entry.ts", 'export { value } from "../lib/first";']]),
  })).toThrow(/baseline changed on disk.*lib[\\/]links[\\/]second\.ts/);
});

test("an experiment reports newly introduced declaration errors", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { ...compilerOptions, declaration: true }, files: ["entry.ts"] }),
    "entry.ts": "export const Service = class { token = 1; };",
  });

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.diagnostics).toBeUndefined();
  expect(analyzeExperiment({
    files: new Map([["entry.ts", "export const Service = class { private token = 1; };"]]),
  }).diagnostics).toEqual([expect.objectContaining({ code: "TS4094", file: "entry.ts" })]);
});

test("a disk edit invalidates the baseline even when the experiment shadows the edited file", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const source = "export const diskValue = 1;";
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, "src/value.ts": source });
  const file = join(fixture.path, "src/value.ts");
  const { atime, mtime } = statSync(file);
  const { analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));

  writeFileSync(file, "export const diskValue = 2;");
  utimesSync(file, atime, mtime);
  expect(() => analyzeExperiment({
    files: new Map([["src/value.ts", "export const diskValue = 3;"]]),
  })).toThrow(/baseline changed on disk.*value\.ts/);
  writeFileSync(file, source);
  expect(() => analyzeExperiment({})).toThrow(/baseline changed on disk/);
});

test("discovery changes on disk invalidate the baseline", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, "src/value.ts": "export const diskValue = 1;" });
  const { analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  writeFileSync(join(fixture.path, "src/added.ts"), "export const fromDisk = true;");

  expect(() => analyzeExperiment({})).toThrow(/baseline changed on disk.*src/);
});

test.each([
  { action: "edited", change: (path: string) => writeFileSync(path, "export const extra = 2;") },
  { action: "deleted", change: unlinkSync },
])("an experiment invalidates the baseline if a newly referenced disk input was $action", ({ change }) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  writeFixtureFiles(fixture.path, {
    "tsconfig.json": config,
    "src/value.ts": "export const diskValue = 1;",
    "lib/extra.ts": "export const extra = 1;",
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const experiment = {
    files: new Map([["src/value.ts", 'export { extra } from "../lib/extra";']]),
  };
  expect(baseline.sourceFiles).toEqual(["src/value.ts"]);
  change(join(fixture.path, "lib/extra.ts"));

  expect(() => analyzeExperiment(experiment)).toThrow(/baseline changed on disk.*lib/);
});

test.each([
  {
    removed: "file",
    remove: (root: string) => unlinkSync(join(root, "shared/value.ts")),
  },
  {
    removed: "directory",
    remove: (root: string) => renameSync(join(root, "shared"), join(root, "renamed")),
  },
])("an experiment invalidates the baseline if a sibling dependency's $removed disappeared", ({ remove }) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  writeFixtureFiles(fixture.path, {
    "app/tsconfig.json": config,
    "app/src/entry.ts": "export const entry = 1;",
    "shared/value.ts": "export const value = 2;",
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "app/tsconfig.json"));
  expect(baseline.sourceFiles).toEqual(["src/entry.ts"]);

  remove(fixture.path);

  expect(() => analyzeExperiment({
    files: new Map([["src/entry.ts", 'export { value } from "../../shared/value";']]),
  })).toThrow(/baseline changed on disk.*shared/);
});

test.each([
  { directory: "", specifier: "../../missing/value" },
  { directory: "shared/", specifier: "../../shared/missing" },
])("an unrelated change in the directory for $specifier preserves the missing-import diagnostic", ({ directory, specifier }) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  writeFixtureFiles(fixture.path, {
    "app/tsconfig.json": config,
    "app/src/entry.ts": "export const entry = 1;",
    "shared/existing.txt": "",
  });
  const { analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "app/tsconfig.json"));
  writeFileSync(join(fixture.path, directory, "unrelated.txt"), "");

  expect(analyzeExperiment({
    files: new Map([["src/entry.ts", `export { value } from "${specifier}";`]]),
  }).diagnostics).toEqual([expect.objectContaining({ code: "TS2307", file: "src/entry.ts" })]);
});

test("moving an existing directory into a newly referenced path invalidates the baseline", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const configPath = join(fixture.path, "app/tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "app/tsconfig.json": config,
    "app/src/entry.ts": "export const entry = 1;",
    "shared/old/lib/package.json": '{"type":"module"}',
    "shared/old/lib/value.ts": "export const value = 2;",
  });
  const experiment = {
    files: new Map([["src/entry.ts", 'export { value } from "../../shared/new/lib/value";']]),
  };
  expect(createTypeScriptExperimentSession(configPath).analyzeExperiment(experiment).diagnostics)
    .toEqual([expect.objectContaining({ code: "TS2307" })]);

  const { analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  renameSync(join(fixture.path, "shared/old"), join(fixture.path, "shared/new"));

  expect(() => analyzeExperiment(experiment)).toThrow(/baseline changed on disk.*shared[\\/]new/);
});

test("a broken experiment can be replayed after a successful sibling without leaking either edit", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-experiment-"));
  const file = "src/user.ts";
  const service = "export function getUser(): string { return 'Ada'; }";
  const caller = "import { getUser } from './user';\nexport const name = getUser().toUpperCase();";
  writeFixtureFiles(fixture.path, { "tsconfig.json": config, [file]: service, "src/app.ts": caller });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(join(fixture.path, "tsconfig.json"));
  const widen = { files: new Map([[file, service.replace(": string", ": string | null")]]) };
  const broken = analyzeExperiment(widen);
  expect(broken.diagnostics).toEqual([expect.objectContaining({ file: "src/app.ts", line: 2, code: "TS2531" })]);

  const moved = analyzeExperiment({
    removedPaths: new Set([file]),
    files: new Map([["src/data/user.ts", service], ["src/app.ts", caller.replace("./user", "./data/user")]]),
  });
  expect(moved.diagnostics).toBeUndefined();
  expect(moved.sourceFiles).toEqual(["src/app.ts", "src/data/user.ts"]);
  expect(analyzeExperiment(widen)).toEqual(broken);
  expect(analyzeExperiment({})).toEqual(baseline);
  expect(baseline.sourceFiles).toEqual(["src/app.ts", file]);
  expect(baseline.diagnostics).toBeUndefined();
  expect(existsSync(join(fixture.path, "src/data"))).toBe(false);
  expect(readFileSync(join(fixture.path, file), "utf8")).toBe(service);
  expect(readFileSync(join(fixture.path, "src/app.ts"), "utf8")).toBe(caller);
});
