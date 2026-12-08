import { renameSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTypeScriptExperimentSession } from "../../src/experiments/typescript-experiments.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { sourceGlobConfig } from "./project-config.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("a retargeted symlink invalidates a baseline before its first import", () => {
  using fixture = createTempDirectory("experiment");
  const link = join(fixture.path, "lib/value.ts");
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, {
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
  using fixture = createTempDirectory("experiment");
  const intermediate = join(fixture.path, "lib/links/second.ts");
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, {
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

test("a disk edit invalidates the baseline even when the experiment shadows the edited file", () => {
  using fixture = createTempDirectory("experiment");
  const source = "export const diskValue = 1;";
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, { "src/value.ts": source });
  const file = join(fixture.path, "src/value.ts");
  const { atime, mtime } = statSync(file);
  const { analyzeExperiment } = createTypeScriptExperimentSession(configPath);

  writeFileSync(file, "export const diskValue = 2;");
  utimesSync(file, atime, mtime);
  expect(() => analyzeExperiment({
    files: new Map([["src/value.ts", "export const diskValue = 3;"]]),
  })).toThrow(/baseline changed on disk.*value\.ts/);
  writeFileSync(file, source);
  expect(() => analyzeExperiment({})).toThrow(/baseline changed on disk/);
});

test("discovery changes on disk invalidate the baseline", () => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, { "src/value.ts": "export const diskValue = 1;" });
  const { analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  writeFileSync(join(fixture.path, "src/added.ts"), "export const fromDisk = true;");

  expect(() => analyzeExperiment({})).toThrow(/baseline changed on disk.*src/);
});

test.each([
  { action: "edited", change: (path: string) => writeFileSync(path, "export const extra = 2;") },
  { action: "deleted", change: unlinkSync },
])("an experiment invalidates the baseline if a newly referenced disk input was $action", ({ change }) => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, {
    "src/value.ts": "export const diskValue = 1;",
    "lib/extra.ts": "export const extra = 1;",
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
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
  using fixture = createTempDirectory("experiment");
  writeFixtureFiles(fixture.path, {
    "app/tsconfig.json": JSON.stringify(sourceGlobConfig),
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
  using fixture = createTempDirectory("experiment");
  writeFixtureFiles(fixture.path, {
    "app/tsconfig.json": JSON.stringify(sourceGlobConfig),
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
  using fixture = createTempDirectory("experiment");
  const configPath = join(fixture.path, "app/tsconfig.json");
  writeFixtureFiles(fixture.path, {
    "app/tsconfig.json": JSON.stringify(sourceGlobConfig),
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
