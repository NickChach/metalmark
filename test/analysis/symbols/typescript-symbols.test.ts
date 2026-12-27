import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { getSymbolIdentity } from "../../../src/graph/source-identity.ts";
import { collectTopLevelDeclarations } from "../../../src/analysis/symbols/typescript-declarations.ts";
import { withTypeScriptProject } from "../../../src/project/typescript-project.ts";
import { listTypeScriptSymbols } from "../../../src/analysis/symbols/typescript-symbols.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";

test("function IDs distinguish modules and survive declaration line shifts", () => {
  using fixture = createTempDirectory("symbols");
  const configPath = join(fixture.path, "tsconfig.json");
  const usersPath = join(fixture.path, "users.ts");
  const usersSource = 'export function getUser() { return "public"; }';
  writeFileSync(configPath, '{ "files": ["users.ts", "admin.ts"] }');
  writeFileSync(usersPath, usersSource);
  writeFileSync(join(fixture.path, "admin.ts"), [
    "export {};",
    "function getUser() {",
    "  function nested() {}",
    "  return nested;",
    "}",
  ].join("\n"));

  const before = listTypeScriptSymbols(configPath);
  expect(before).toMatchObject({
    configPath,
    symbols: [
      {
        id: "function:admin.ts#getUser", kind: "function", name: "getUser", file: "admin.ts",
        line: 2, column: 10, inferredType: "() => () => void",
      },
      {
        id: "function:admin.ts#getUser::nested", kind: "function", name: "getUser::nested", file: "admin.ts",
        line: 3, column: 12, inferredType: "() => void",
      },
      {
        id: "function:users.ts#getUser", kind: "function", name: "getUser", file: "users.ts",
        line: 1, column: 17, inferredType: "() => string",
      },
    ],
  });

  writeFileSync(usersPath, `\n${usersSource}`);
  expect(listTypeScriptSymbols(configPath).symbols).toEqual([
    before.symbols[0],
    before.symbols[1],
    { ...before.symbols[2], line: 2 },
  ]);
});

test("overloads produce one symbol located at the implementation when present", () => {
  using fixture = createTempDirectory("symbols");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["functions.ts"] }');
  writeFileSync(join(fixture.path, "functions.ts"), [
    "export function getUser(id: string): string;",
    "export function getUser(id: number): string;",
    "export function getUser(id: number | string) { return String(id); }",
    "declare function findUser(id: string): string;",
    "declare function findUser(id: number): string;",
    "export default function () {}",
  ].join("\n"));

  expect(listTypeScriptSymbols(configPath).symbols).toMatchObject([
    { id: "function:functions.ts#getUser", line: 3, column: 17 },
    { id: "function:functions.ts#findUser", line: 4, column: 18 },
    { id: "function:functions.ts#default", name: "default", line: 6, column: 8, inferredType: "() => void" },
  ]);
});

test("distinguishes static methods from instance overloads and locates their implementations", () => {
  using fixture = createTempDirectory("symbols");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["service.ts"] }');
  writeFileSync(join(fixture.path, "service.ts"), [
    "export class Service {",
    "  run(value: number): void;",
    "  run(value: string): void;",
    "  run(value: number | string) {}",
    "  static run() {}",
    "}",
  ].join("\n"));

  const { symbols } = listTypeScriptSymbols(configPath);
  expect(symbols.filter(({ kind }) => kind === "method")).toMatchObject([
    { id: "method:service.ts#Service%23run", name: "Service#run", line: 4 },
    { id: "method:service.ts#Service.run", name: "Service.run", line: 5 },
  ]);
});

test("extracts named top-level declarations and individual destructured bindings", () => {
  using fixture = createTempDirectory("symbols");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["catalog.ts"] }');
  writeFileSync(join(fixture.path, "catalog.ts"), [
    "export interface Entry { title: string }",
    "export interface Entry { description?: string }",
    "export type Search = (entry: Entry) => string;",
    "export const Search: Search = entry => entry.title;",
    "let query = '', limit = 10;",
    "var attempts = 0;",
    "const { title: label, items: [first, , ...remaining], ...other } = { title: '', items: [] };",
    "export class Catalog { lookup() { const local = 1; return local; } }",
    "export default class {}",
  ].join("\n"));

  expect(listTypeScriptSymbols(configPath).symbols).toMatchObject([
    { id: "interface:catalog.ts#Entry", name: "Entry", kind: "interface", line: 1, column: 18 },
    { id: "property:catalog.ts#Entry%23title", name: "Entry#title", line: 1, column: 26 },
    { id: "property:catalog.ts#Entry%23description", name: "Entry#description", line: 2, column: 26 },
    { id: "type-alias:catalog.ts#Search", name: "Search", kind: "type-alias", line: 3, column: 13 },
    { id: "variable:catalog.ts#Search", name: "Search", kind: "variable", line: 4, column: 14 },
    { id: "variable:catalog.ts#query", line: 5, column: 5, inferredType: "string" },
    { id: "variable:catalog.ts#limit", line: 5, column: 17, inferredType: "number" },
    { id: "variable:catalog.ts#attempts", line: 6, column: 5, inferredType: "number" },
    { id: "variable:catalog.ts#label", line: 7, column: 16, inferredType: "string" },
    { id: "variable:catalog.ts#first", line: 7 },
    { id: "variable:catalog.ts#remaining", line: 7 },
    { id: "variable:catalog.ts#other", line: 7 },
    { id: "class:catalog.ts#Catalog", name: "Catalog", kind: "class", line: 8, column: 14 },
    { id: "method:catalog.ts#Catalog%23lookup", name: "Catalog#lookup", kind: "method", line: 8, column: 24 },
    { id: "class:catalog.ts#default", name: "default", line: 9, column: 8 },
  ]);
});

test("keeps declaration locations and gives each project's symbols distinct repository IDs", () => {
  using fixture = createTempDirectory("symbols");
  const source = [
    "export function run(id: string): string;",
    "export function run(id: string) { return id; }",
    "export interface Entry { id: string }",
    "export interface Entry { label?: string }",
  ].join("\n");

  for (const project of ["api", "web"]) {
    const directory = join(fixture.path, project);
    const configPath = join(directory, "tsconfig.json");
    mkdirSync(join(directory, "src"), { recursive: true });
    writeFileSync(configPath, '{ "files": ["src/index.ts"] }');
    writeFileSync(join(directory, "src/index.ts"), source);

    const declarations = withTypeScriptProject(configPath, ({ project, sourceFiles: [path] }) => {
      const sourceFile = project.program.getSourceFile(path);
      assert(sourceFile, `Expected the compiler to load ${path}`);
      return collectTopLevelDeclarations(sourceFile, path);
    });

    expect(declarations).toMatchObject([
      { name: "run", line: 1, hasImplementation: false },
      { name: "run", line: 2, hasImplementation: true },
      { name: "Entry", line: 3 },
      { name: "Entry#id", line: 3 },
      { name: "Entry", line: 4 },
      { name: "Entry#label", line: 4 },
    ]);
    expect(declarations.map(declaration => getSymbolIdentity(fixture.path, declaration).id)).toEqual([
      `function:${project}/src/index.ts#run`,
      `function:${project}/src/index.ts#run`,
      `interface:${project}/src/index.ts#Entry`,
      `property:${project}/src/index.ts#Entry%23id`,
      `interface:${project}/src/index.ts#Entry`,
      `property:${project}/src/index.ts#Entry%23label`,
    ]);
    expect(listTypeScriptSymbols(configPath).symbols).toMatchObject([
      { id: "function:src/index.ts#run", line: 2 },
      { id: "interface:src/index.ts#Entry", line: 3 },
      { id: "property:src/index.ts#Entry%23id", line: 3 },
      { id: "property:src/index.ts#Entry%23label", line: 4 },
    ]);
  }
});
