import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTypeScriptExperimentSession } from "../../src/experiments/typescript-experiments.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { sourceGlobConfig } from "./project-config.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("a hypothetical return type change checks unchanged callers without writing either file", () => {
  using fixture = createTempDirectory("experiment");
  const service = [
    "export interface User { name: string }",
    'export function getUser(): User { return { name: "Ada" }; }',
  ].join("\n");
  const caller = 'import { getUser } from "./user";\nconst user = getUser();\nexport const name = user.name;\n';
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, {
    "src/user.ts": service,
    "src/caller.ts": caller,
  });

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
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

test("experiments with different edits to the same file share only the disk baseline", () => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, {
    "src/value.ts": "export const diskValue = 1;",
  });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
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

test("a broken experiment can be replayed after a successful sibling without leaking either edit", () => {
  using fixture = createTempDirectory("experiment");
  const file = "src/user.ts";
  const service = "export function getUser(): string { return 'Ada'; }";
  const caller = "import { getUser } from './user';\nexport const name = getUser().toUpperCase();";
  const configPath = writeTypeScriptProject(fixture.path, sourceGlobConfig, { [file]: service, "src/app.ts": caller });
  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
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
