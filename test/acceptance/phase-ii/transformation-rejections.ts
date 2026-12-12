import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotFixture } from "../../fixtures/snapshot-fixture.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";
import { fn, symbol } from "./fixtures/experiment-case.ts";
import { defaultConfig, runBuiltProjectCommand } from "./project.ts";

function verifyRejection(
  name: string, files: Record<string, string>, args: string[], error: RegExp, config = defaultConfig,
) {
  test(name, () => {
    using fixture = createTempDirectory("transform-rejection");
    writeTypeScriptProject(fixture.path, config, files);
    const disk = snapshotFixture(fixture.path);
    const result = runBuiltProjectCommand(fixture.path, "experiment", args);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, error, name);
    assert.equal(result.stdout, "", name);
    assert.deepEqual(snapshotFixture(fixture.path), disk, name);
  });
}

verifyRejection("a project inherits noCheck", {
  "base.json": '{"compilerOptions":{"noCheck":true,"types":[]}}',
  "user.ts": fn + "\ngetUser();",
}, [...symbol, "--parameters", "required: number"], /Experiments require semantic checking/u,
'{"extends":"./base.json","files":["user.ts"]}');

verifyRejection("an invalid parameter fragment", { "user.ts": fn }, [...symbol, "--parameters", "x: string) {}"],
  /must be a TypeScript parameter list/u);
verifyRejection("a nonexistent import location", { "user.ts": fn }, ["--remove-import", "user.ts:1:1"],
  /No static import starts at/u);
verifyRejection("an invalid property type fragment", { "user.ts": "export interface User {}" },
  ["--symbol", "interface:user.ts#User", "--interface-property", "id", "--property-type", "string; other: number"],
  /must be a single valid TypeScript property type/u);
verifyRejection("a rename that captures a caller without changing its type",
  { "user.ts": fn, "app.ts": "import { getUser } from './user';\nfunction call(findUser: () => string) { return getUser(); }" },
  [...symbol, "--rename", "findUser", "--mode", "coordinated"], /changes or conflicts with a binding/u);
const coordinatedMove = [...symbol, "--move-to", "destination.ts", "--mode", "coordinated"];
verifyRejection("a move into a destination name collision",
  { "user.ts": fn, "destination.ts": "export function getUser() {}" }, coordinatedMove, /already declares, imports, or exports/u);
verifyRejection("a move with a private dependency",
  { "user.ts": "const name = 'Ada';\nexport function getUser() { return name; }", "destination.ts": "export {};" },
  coordinatedMove, /private to the original module/u);

verifyRejection("selecting two transformations in one experiment", { "user.ts": fn },
  [...symbol, "--return-type", "number", "--delete-function"], /Select exactly one experiment transformation/u);
verifyRejection("requesting coordinated mode for a parameter edit", { "user.ts": fn },
  [...symbol, "--parameters", "", "--mode", "coordinated"], /with --rename or --move-to/u);
verifyRejection("a declaration edit without a symbol", { "user.ts": fn },
  ["--delete-function"], /requires --symbol/u);
verifyRejection("function deletion selects an interface", { "user.ts": "export interface User {}" },
  ["--symbol", "interface:user.ts#User", "--delete-function"], /top-level TypeScript function declaration/u);
verifyRejection("a return type change on an overloaded function",
  { "user.ts": "export function getUser(id: number): string;\nexport function getUser(id: number) { return String(id); }" },
  [...symbol, "--return-type", "number"], /requires a function with a single declaration/u);
verifyRejection("a return type fragment adds a declaration", { "user.ts": fn },
  [...symbol, "--return-type", "string { return 'Ada'; } function extra(): string"],
  /must be a single valid TypeScript return type/u);
verifyRejection("import removal also receives a symbol ID",
  { "user.ts": fn, "app.ts": "import './user';" },
  [...symbol, "--remove-import", "app.ts:1:1"], /selects its target by location/u);
verifyRejection("an interface property edit omits the type", { "user.ts": "export interface User {}" },
  ["--symbol", "interface:user.ts#User", "--interface-property", "id"], /requires --property-type/u);
verifyRejection("a rename uses an invalid identifier", { "user.ts": fn },
  [...symbol, "--rename", "get-user"], /requires a valid TypeScript identifier/u);
verifyRejection("a move targets a file outside the configured program", { "user.ts": fn },
  [...symbol, "--move-to", "missing.ts"], /requires an existing TypeScript module/u);
verifyRejection("a move targets a script with no module boundary",
  { "user.ts": fn, "destination.ts": "const internal = 1;" },
  [...symbol, "--move-to", "destination.ts"], /requires an existing TypeScript module/u);
verifyRejection("a cross-directory coordinated move contains a module-relative dynamic import",
  {
    "user.ts": "export function getUser() { return import('./data'); }",
    "data.ts": "export const user = 'Ada';",
    "feature/destination.ts": "export {};",
  },
  [...symbol, "--move-to", "feature/destination.ts", "--mode", "coordinated"], /cannot relocate imports/u);
for (const [name, expression] of [
  ["calls a wrapped CommonJS loader", "(require)('./data')"],
  ["resolves through the CommonJS loader", '(require)["resolve"]("./data")'],
]) {
  verifyRejection(`a cross-directory coordinated move ${name}`, {
    "globals.d.ts": "declare const require: { (id: string): unknown; resolve(id: string): string };",
    "user.ts": `export function getUser() { return ${expression}; }`,
    "data.ts": "export const user = 'Ada';",
    "feature/data.ts": "export const user = 'Grace';",
    "feature/destination.ts": "export {};",
  }, [...symbol, "--move-to", "feature/destination.ts", "--mode", "coordinated"], /cannot relocate imports/u);
}
verifyRejection("a cross-directory coordinated move uses the CommonJS directory global",
  {
    "globals.d.ts": "declare const __dirname: string;",
    "user.ts": "export function getUser() { return __dirname + '/data.json'; }",
    "feature/destination.ts": "export {};",
  },
  [...symbol, "--move-to", "feature/destination.ts", "--mode", "coordinated"], /CommonJS global "__dirname"/u);
verifyRejection("a same-directory coordinated move uses the CommonJS filename global",
  {
    "globals.d.ts": "declare const __filename: string;",
    "user.ts": "export function getUser() { return __filename; }",
    "destination.ts": "export {};",
  },
  coordinatedMove, /CommonJS global "__filename"/u);
verifyRejection("a same-directory coordinated move uses file-specific import metadata",
  {
    "user.ts": "export function getUser() { return import.meta.url; }",
    "destination.ts": "export {};",
  },
  coordinatedMove, /cannot relocate import\.meta/u);
verifyRejection("a coordinated move would split merged function and namespace declarations",
  {
    "user.ts": fn + "\nexport namespace getUser { export const tag = 'id'; }",
    "destination.ts": "export {};",
    "app.ts": "import { getUser } from './user';\nexport const tag = getUser.tag;",
  },
  coordinatedMove, /function without merged declarations/u);
