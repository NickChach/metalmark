import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { runProjectCli, runProjectCommand } from "./project-cli.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test.each([
  { edit: "widening an annotation across lines", initialType: "User", returnType: "User\n  | null", introduced: true },
  { edit: "narrowing an annotation", initialType: "User | null", returnType: "User", introduced: false },
  { edit: "adding an annotation", initialType: undefined, returnType: "User | null", introduced: true },
])("experiment reports the caller diagnostic delta after $edit", ({ initialType, returnType, introduced }) => {
  using fixture = createTempDirectory("cli-experiment");
  const annotation = initialType === undefined ? "" : `: ${initialType}`;
  const service = [
    "export interface User { name: string }",
    `export function getUser()${annotation} { return { name: "Ada" }; } export const existing: number = "broken";`,
  ].join("\n");
  const caller = [
    'import { getUser, type User } from "./user";',
    "const user = getUser();",
    "export const name = user.name;",
    "declare const other: User | null;",
    "export const otherName = other.name;",
  ].join("\n");
  writeTypeScriptProject(fixture.path, '{"compilerOptions":{"strict":true},"files":["src/caller.ts"]}', {
    "src/user.ts": service,
    "src/caller.ts": caller,
  });

  const symbolId = "function:src/user.ts#getUser";
  const report = runProjectCommand(fixture.path, "experiment", ["--symbol", symbolId, "--return-type", returnType]);
  const expectedDiagnostic = {
    code: "TS18047", severity: "error", message: "'user' is possibly 'null'.", file: "src/caller.ts", line: 3, column: 21,
  };
  expect(report).toMatchObject({
    configPath: join(fixture.path, "tsconfig.json"),
    symbolId,
    returnType,
    introducedDiagnostics: introduced ? [expectedDiagnostic] : [],
    resolvedDiagnostics: introduced ? [] : [expectedDiagnostic],
  });
  expect(readFileSync(join(fixture.path, "src/user.ts"))).toEqual(Buffer.from(service));
  expect(readFileSync(join(fixture.path, "src/caller.ts"))).toEqual(Buffer.from(caller));
}, 15_000);

test("experiment rejects source text that extends beyond the return annotation", () => {
  using fixture = createTempDirectory("cli-experiment-invalid");
  writeTypeScriptProject(fixture.path, '{"files":["user.ts"]}', {
    "user.ts": "export function getUser(): string { return 'Ada'; }",
  });
  const result = runProjectCli(fixture.path, "experiment", [
    "--symbol", "function:user.ts#getUser",
    "--return-type", "string { return 'Bea'; } function extra(): string",
  ]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("--return-type must be a single valid TypeScript return type.");
  expect(result.stdout).toBe("");
});

test("experiment rejects overloaded functions declared across files", () => {
  using fixture = createTempDirectory("cli-experiment-overloads");
  writeTypeScriptProject(fixture.path, '{"files":["first.d.ts","second.d.ts"]}', {
    "first.d.ts": "declare function getUser(id: number): string;",
    "second.d.ts": "declare function getUser(id: string): string;",
  });
  const result = runProjectCli(fixture.path, "experiment", [
    "--symbol", "function:first.d.ts#getUser",
    "--return-type", "string | null",
  ]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("requires a function with a single declaration.");
  expect(result.stdout).toBe("");
});
