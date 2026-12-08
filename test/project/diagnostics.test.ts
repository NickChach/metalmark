import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inspectTypeScriptProject } from "../../src/project/typescript-project.ts";
import { singleFileProject } from "../fixtures/single-file-project.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("ingestion reports TypeScript diagnostics for invalid configuration", () => {
  using fixture = createTempDirectory("project");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "compilerOptions":');

  expect(() => inspectTypeScriptProject(configPath)).toThrow("error TS1109");
});

test("ingestion lists each overlapping compiler diagnostic once", () => {
  using fixture = createTempDirectory("project");
  writeTypeScriptProject(fixture.path, { compilerOptions: { allowJs: true }, files: ["first.js", "second.js"] }, {
    "first.js": "module.exports = 1;",
    "second.js": "module.exports = 2;",
  });

  const { diagnostics } = inspectTypeScriptProject(join(fixture.path, "tsconfig.json"));
  expect(diagnostics).toEqual([
    { code: "TS5055", severity: "error", message: expect.stringContaining("first.js") },
    { code: "TS5055", severity: "error", message: expect.stringContaining("second.js") },
  ]);
});

test.each([{ declaration: true }, { composite: true }])("ingestion reports declaration diagnostics with %j", options => {
  using fixture = singleFileProject("entry.ts", [
    "export const Service = class { private token = 1; read() { return this.token; } };",
  ], options);

  expect(inspectTypeScriptProject(fixture.configPath).diagnostics).toEqual([
    expect.objectContaining({ code: "TS4094", severity: "error", file: "entry.ts", line: 1 }),
  ]);
});
