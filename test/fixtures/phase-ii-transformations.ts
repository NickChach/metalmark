export const config = '{"compilerOptions":{"strict":true,"module":"esnext"},"include":["**/*.ts"]}';

export interface ExperimentCase {
  name: string;
  baseline: Record<string, string>;
  modified: Record<string, string>;
  args: string[];
  reportFields: Record<string, string>;
  introduced?: string[];
  resolved?: string[];
  shiftedDiagnostics?: [before: string, after: string][];
  configText?: string;
}

export const fn = "export function getUser(): string {\n  return 'Ada';\n}";
const remaining = "export const unrelated: number = 'broken';";
const userFunction = "function:user.ts#getUser";
export const symbol = ["--symbol", userFunction];
export const transforms: ExperimentCase[] = [
  {
    name: "return type",
    baseline: { "user.ts": fn, "app.ts": "import { getUser } from './user';\ngetUser().toUpperCase();" },
    modified: { "user.ts": fn.replace("string", "string | null") },
    args: [...symbol, "--return-type", "string | null"],
    reportFields: { symbolId: userFunction, returnType: "string | null" },
    introduced: ["app.ts(2,1): TS2531"],
  },
  {
    name: "one return type edit both resolves and introduces a caller error",
    baseline: {
      "user.ts": "export function getUser(): string | number { return 'Ada'; }",
      "app.ts": [
        "import { getUser } from './user';",
        "export const text: string | null = getUser();",
        "export const previous: string | number = getUser();",
        "export const unrelated: number = 'broken';",
      ].join("\n"),
    },
    modified: { "user.ts": "export function getUser(): string | null { return 'Ada'; }" },
    args: [...symbol, "--return-type", "string | null"],
    reportFields: { symbolId: userFunction, returnType: "string | null" },
    resolved: ["app.ts(2,14): TS2322"],
    introduced: ["app.ts(3,14): TS2322"],
  },
  {
    name: "reapplying an existing annotation with a pre-existing error",
    baseline: { "user.ts": fn + "\n" + remaining + "\nthrow new Error('application code executed');" },
    modified: {},
    args: [...symbol, "--return-type", "string"],
    reportFields: { symbolId: userFunction, returnType: "string" },
  },
  {
    name: "function deletion with a shifted baseline error",
    baseline: { "user.ts": fn + "\n" + remaining, "app.ts": "import { getUser } from './user';\ngetUser();" },
    modified: { "user.ts": "\n" + remaining },
    args: [...symbol, "--delete-function"],
    reportFields: { operation: "delete-function", symbolId: userFunction },
    introduced: ["app.ts(1,10): TS2305"],
    shiftedDiagnostics: [["user.ts(4,14): TS2322", "user.ts(2,14): TS2322"]],
  },
  {
    name: "required parameter",
    baseline: { "user.ts": fn, "app.ts": "import { getUser } from './user';\ngetUser();" },
    modified: { "user.ts": fn.replace("()", "(id: string)") },
    args: [...symbol, "--parameters", "id: string"],
    reportFields: { operation: "replace-parameters", symbolId: userFunction, parameters: "id: string" },
    introduced: ["app.ts(2,1): TS2554"],
  },
  {
    name: "required interface property",
    baseline: {
      "user.ts": "export interface User {}",
      "app.ts": "import { User } from './user';\nclass Person implements User {}",
    },
    modified: { "user.ts": "export interface User {\n  \"id\": string;\n}" },
    args: ["--symbol", "interface:user.ts#User", "--interface-property", "id", "--property-type", "string"],
    reportFields: { operation: "edit-interface-property", symbolId: "interface:user.ts#User", property: "id", propertyType: "string" },
    introduced: ["app.ts(2,7): TS2420"],
  },
  {
    name: "an empty parameter list removes the signature dependency and rejects a formerly valid call",
    baseline: {
      "model.ts": "export interface Query { id: string }",
      "user.ts": "import type { Query } from './model';\nexport function getUser(query: Query): string { return 'Ada'; }",
      "app.ts": "import { getUser } from './user';\ngetUser({ id: '42' });",
    },
    modified: {
      "user.ts": "import type { Query } from './model';\nexport function getUser(): string { return 'Ada'; }",
    },
    args: [...symbol, "--parameters", ""],
    reportFields: { operation: "replace-parameters", symbolId: userFunction, parameters: "" },
    introduced: ["app.ts(2,9): TS2554"],
  },
  {
    name: "an interface property edit introduces a recursive type dependency",
    baseline: {
      "model.ts": "export interface Branch { leaf: Leaf }\nexport interface Leaf { parent?: string }",
    },
    modified: {
      "model.ts": "export interface Branch { leaf: Leaf }\nexport interface Leaf { parent?: Branch }",
    },
    args: ["--symbol", "interface:model.ts#Leaf", "--interface-property", "parent", "--property-type", "Branch"],
    reportFields: {
      operation: "edit-interface-property", symbolId: "interface:model.ts#Leaf", property: "parent", propertyType: "Branch",
    },
  },
  {
    name: "existing readonly optional interface property",
    baseline: {
      "user.ts": "export interface User { readonly id?: number }",
      "app.ts": [
        "import type { User } from './user';",
        "export const user: User = { id: 'Ada' };",
        "export const unnamed: User = {};",
        "user.id = undefined;",
      ].join("\n"),
    },
    modified: { "user.ts": "export interface User { readonly id?: string }" },
    args: ["--symbol", "interface:user.ts#User", "--interface-property", "id", "--property-type", "string"],
    reportFields: { operation: "edit-interface-property", symbolId: "interface:user.ts#User", property: "id", propertyType: "string" },
    resolved: ["app.ts(2,29): TS2322"],
  },
  {
    name: "one of two static imports from the same module",
    baseline: {
      "user.ts": fn + "\nexport const existing = 1;",
      "app.ts": "import { getUser } from './user';\nimport { existing } from './user';\ngetUser();\nexisting;",
    },
    modified: { "app.ts": "\nimport { existing } from './user';\ngetUser();\nexisting;" },
    args: ["--remove-import", "app.ts:1:1"],
    reportFields: { operation: "remove-import", location: "app.ts:1:1" },
    introduced: ["app.ts(3,1): TS2304"],
  },
  {
    name: "isolated rename",
    baseline: { "user.ts": fn, "app.ts": "import { getUser } from './user';\ngetUser();" },
    modified: { "user.ts": fn.replace("getUser", "findUser") },
    args: [...symbol, "--rename", "findUser"],
    reportFields: { operation: "rename", symbolId: userFunction, newName: "findUser", mode: "isolated" },
    introduced: ["app.ts(1,10): TS2305"],
  },
  {
    name: "coordinated rename through aliases and a barrel",
    baseline: {
      "node_modules/vitest/package.json": '{"name":"vitest","types":"./index.d.ts"}',
      "node_modules/vitest/index.d.ts": "export declare function it(name: string, run: () => void): void;",
      "user.test.ts": "import { it } from 'vitest';\nimport { getUser } from './user';\nit('lookup', () => getUser());",
      "user.ts": fn,
      "index.ts": "export { getUser } from './user';",
      "app.ts": [
        "import { getUser, getUser as localName } from './index';",
        "import * as users from './index';",
        "getUser(); localName(); users.getUser(); users['getUser']();",
        "const options = { getUser };",
        "function local(getUser: () => void) { getUser(); }",
      ].join("\n"),
    },
    modified: {
      "user.test.ts": "import { it } from 'vitest';\nimport { findUser } from './user';\nit('lookup', () => findUser());",
      "user.ts": fn.replace("getUser", "findUser"),
      "index.ts": "export { findUser } from './user';",
      "app.ts": [
        "import { findUser, findUser as localName } from './index';",
        "import * as users from './index';",
        "findUser(); localName(); users.findUser(); users['findUser']();",
        "const options = { getUser: findUser };",
        "function local(getUser: () => void) { getUser(); }",
      ].join("\n"),
    },
    args: [...symbol, "--rename", "findUser", "--mode", "coordinated"],
    reportFields: { operation: "rename", symbolId: userFunction, newName: "findUser", mode: "coordinated" },
  },
  {
    name: "coordinated rename with several edits before an existing diagnostic",
    baseline: {
      "user.ts": fn,
      "app.ts": "import { getUser } from './user';\ngetUser(); getUser(); const unrelated: number = 'broken';",
    },
    modified: {
      "user.ts": fn.replace("getUser", "findUser"),
      "app.ts": "import { findUser } from './user';\nfindUser(); findUser(); const unrelated: number = 'broken';",
    },
    args: [...symbol, "--rename", "findUser", "--mode", "coordinated"],
    reportFields: { operation: "rename", symbolId: userFunction, newName: "findUser", mode: "coordinated" },
    shiftedDiagnostics: [["app.ts(2,29): TS2322", "app.ts(2,31): TS2322"]],
  },
  {
    name: "isolated move between modules",
    baseline: {
      "user.ts": fn + "\nexport const existing = 1;",
      "destination.ts": "export {};",
      "app.ts": "import { getUser } from './user';\ngetUser();",
    },
    modified: {
      "user.ts": "\nexport const existing = 1;",
      "destination.ts": "export {};\n\n" + fn + "\n",
    },
    args: [...symbol, "--move-to", "destination.ts"],
    reportFields: { operation: "move", symbolId: userFunction, destination: "destination.ts", mode: "isolated" },
    introduced: ["app.ts(1,10): TS2305"],
  },
  {
    name: "coordinated move across directories with an imported type and a barrel",
    configText: config.replace('"strict":true', '"strict":true,"noUnusedLocals":true'),
    baseline: {
      "data/model.ts": "export interface User { name: string }",
      "user.ts": [
        "import type { User } from './data/model';",
        "export function getUser(): User { return { name: 'Ada' }; }",
        "export const existing = 1;",
      ].join("\n"),
      "feature/destination.ts": "export {};",
      "index.ts": "export { getUser as lookup, existing } from './user';",
      "app.ts": [
        "import { lookup, existing } from './index';",
        "import { getUser as direct, existing as original } from './user';",
        "import * as users from './user';",
        "lookup().name; direct().name; users.getUser().name; existing; original;",
      ].join("\n"),
    },
    modified: {
      "user.ts": [
        "import { getUser } from './feature/destination';",
        "export { getUser };",
        "export const existing = 1;",
      ].join("\n"),
      "feature/destination.ts": [
        "export {};",
        "",
        "import type { User } from '../data/model';",
        "",
        "export function getUser(): User { return { name: 'Ada' }; }",
      ].join("\n"),
      "index.ts": [
        "export { existing } from './user';",
        "export { getUser as lookup } from './feature/destination';",
      ].join("\n"),
      "app.ts": [
        "import { lookup, existing } from './index';",
        "import { existing as original } from './user';",
        "import { getUser as direct } from './feature/destination';",
        "import * as users from './user';",
        "lookup().name; direct().name; users.getUser().name; existing; original;",
      ].join("\n"),
    },
    args: [...symbol, "--move-to", "feature/destination.ts", "--mode", "coordinated"],
    reportFields: { operation: "move", symbolId: userFunction, destination: "feature/destination.ts", mode: "coordinated" },
  },
];
