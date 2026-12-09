import { defaultConfig } from "../project.ts";
import { fn, symbol, userFunction, type ExperimentCase } from "./experiment-case.ts";

export const renameAndMove: readonly ExperimentCase[] = [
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
    name: "coordinated rename preserves a destructured local and updates wrapped namespace keys",
    baseline: {
      "user.ts": fn,
      "app.ts": [
        "import * as users from './user';",
        "const { getUser, ['getUser' as const]: lookup } = users;",
        "getUser(); lookup(); users['getUser' as const](); users[`getUser`]();",
        "const unrelated = { getUser: () => 1 };",
        "const { getUser: other } = unrelated;",
        "other(); unrelated['getUser' as const]();",
      ].join("\n"),
    },
    modified: {
      "user.ts": fn.replace("getUser", "findUser"),
      "app.ts": [
        "import * as users from './user';",
        'const { findUser: getUser, ["findUser" as const]: lookup } = users;',
        'getUser(); lookup(); users["findUser" as const](); users["findUser"]();',
        "const unrelated = { getUser: () => 1 };",
        "const { getUser: other } = unrelated;",
        "other(); unrelated['getUser' as const]();",
      ].join("\n"),
    },
    args: [...symbol, "--rename", "findUser", "--mode", "coordinated"],
    reportFields: { operation: "rename", symbolId: userFunction, newName: "findUser", mode: "coordinated" },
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
    configText: defaultConfig.replace('"strict":true', '"strict":true,"noUnusedLocals":true'),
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
  ...(["mts", "cts"] as const).map(extension => {
    const destination = `destination.${extension}`;
    const specifier = extension === "mts" ? "./destination.mjs" : "./destination.cjs";
    return {
      name: `coordinated move to an explicit .${extension} destination`,
      configText: JSON.stringify({
        compilerOptions: { strict: true, module: extension === "mts" ? "esnext" : "nodenext" },
      }),
      baseline: {
        "user.ts": fn,
        [destination]: "export {};",
        "app.ts": "import { getUser } from './user';\ngetUser();",
      },
      modified: {
        "user.ts": `import { getUser } from "${specifier}";\nexport { getUser };`,
        [destination]: `export {};\n\n${fn}\n`,
        "app.ts": `import { getUser } from "${specifier}";\ngetUser();`,
      },
      args: [...symbol, "--move-to", destination, "--mode", "coordinated"],
      reportFields: { operation: "move", symbolId: userFunction, destination, mode: "coordinated" },
    };
  }),
];
