import { fn, symbol, userFunction, type ExperimentCase } from "./experiment-case.ts";

const remaining = "export const unrelated: number = 'broken';";

export const sourceEdits: readonly ExperimentCase[] = [
  {
    name: "parameter changes preserve a diagnostic between changed types",
    baseline: { "user.ts": "export function getUser(x: number, y: Missing, z: number) {}" },
    modified: { "user.ts": "export function getUser(x: boolean, y: Missing, z: string) {}" },
    args: [...symbol, "--parameters", "x: boolean, y: Missing, z: string"],
    reportFields: { operation: "replace-parameters", symbolId: userFunction, parameters: "x: boolean, y: Missing, z: string" },
    shiftedDiagnostics: [["user.ts(1,39): TS2304", "user.ts(1,40): TS2304"]],
  },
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
];
