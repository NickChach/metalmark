import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { listTypeScriptSymbols } from "../src/typescript-symbols.ts";

test("function IDs distinguish modules and survive declaration line shifts", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-symbols-"));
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
  expect(before).toEqual({
    configPath,
    symbols: [
      { id: "function:admin.ts#getUser", kind: "function", name: "getUser", file: "admin.ts", line: 2, column: 10 },
      { id: "function:users.ts#getUser", kind: "function", name: "getUser", file: "users.ts", line: 1, column: 17 },
    ],
  });

  writeFileSync(usersPath, `\n${usersSource}`);
  expect(listTypeScriptSymbols(configPath).symbols).toEqual([
    before.symbols[0],
    { ...before.symbols[1], line: 2 },
  ]);
});

test("overloads produce one symbol located at the implementation when present", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-symbols-"));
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
  ]);
});
