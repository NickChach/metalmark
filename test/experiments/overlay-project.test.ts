import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTypeScriptExperimentSession } from "../../src/experiments/typescript-experiments.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { experimentCompilerOptions, sourceGlobConfig } from "./project-config.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("a move into a new directory changes glob discovery and import resolution", () => {
  using fixture = createTempDirectory("experiment");
  const oldPath = "src/user.ts";
  const newPath = "src/services/accounts/user.ts";
  const service = 'export function getUser() { return { name: "Ada" }; }';
  const caller = 'import { getUser } from "./user";\nexport function name() { return getUser().name; }';
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, {
    [oldPath]: service,
    "src/caller.ts": caller,
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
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

test("an experiment reports newly introduced declaration errors", () => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: { ...experimentCompilerOptions, declaration: true }, files: ["entry.ts"] }, {
    "entry.ts": "export const Service = class { token = 1; };",
  });

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.diagnostics).toBeUndefined();
  expect(analyzeExperiment({
    files: new Map([["entry.ts", "export const Service = class { private token = 1; };"]]),
  }).diagnostics).toEqual([expect.objectContaining({ code: "TS4094", file: "entry.ts" })]);
});
