import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTypeScriptExperimentSession } from "../../src/experiments/typescript-experiments.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { experimentCompilerOptions } from "./project-config.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test.each(["src/lib/value.ts", "src/alias/value.ts"])("an edit to %s reaches direct and symlinked imports", path => {
  using fixture = createTempDirectory("experiment");
  const source = "export const value = 1;";
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, files: ["src/main.ts"] }, {
    "src/lib/value.ts": source,
    "src/main.ts": [
      'import { value as direct } from "./lib/value";',
      'import { value as alias } from "./alias/value";',
      "export const a: number = direct;",
      "export const b: number = alias;",
    ].join("\n"),
  });
  symlinkSync(join(fixture.path, "src/lib"), join(fixture.path, "src/alias"), "junction");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  const result = analyzeExperiment({ files: new Map([[path, 'export const value = "changed";']]) });

  expect(baseline.diagnostics).toBeUndefined();
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2322", file: "src/main.ts", line: 3 }),
    expect.objectContaining({ code: "TS2322", file: "src/main.ts", line: 4 }),
  ]);
  expect(readFileSync(join(fixture.path, "src/lib/value.ts"), "utf8")).toBe(source);
});

test.each(["lib", "alias"])("a move through %s affects direct and symlinked imports", directory => {
  using fixture = createTempDirectory("experiment");
  const imports = (path: string) => [
    `import { value as direct } from "./lib/${path}";`,
    `import { value as alias } from "./alias/${path}";`,
    "export const total = direct + alias;",
  ].join("\n");
  const source = "export const value = 1;";
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, files: ["entry.ts"] }, {
    "lib/old.ts": source,
    "entry.ts": imports("old"),
  });
  symlinkSync(join(fixture.path, "lib"), join(fixture.path, "alias"), "junction");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  const move = {
    removedPaths: new Set([`${directory}/old.ts`]),
    files: new Map([[`${directory}/new/value.ts`, source]]),
  };
  expect(baseline.diagnostics).toBeUndefined();
  const removed = analyzeExperiment(move);
  expect(removed.sourceFiles).toEqual(["entry.ts"]);
  expect(removed.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2307", line: 1 }),
    expect.objectContaining({ code: "TS2307", line: 2 }),
  ]);
  const moved = analyzeExperiment({ ...move, files: new Map([...move.files, ["entry.ts", imports("new/value")]]) });
  expect(moved.diagnostics).toBeUndefined();
  expect(moved.sourceFiles).toEqual(["alias/new/value.ts", "entry.ts", "lib/new/value.ts"]);
  expect(existsSync(join(fixture.path, "lib/new"))).toBe(false);
  expect(readFileSync(join(fixture.path, "lib/old.ts"), "utf8")).toBe(source);
});

test("glob discovery sees virtual files below a directory symlink", () => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, include: ["alias/**/*.ts"] }, {
    "lib/old.ts": "export const old = 1;",
  });
  symlinkSync(join(fixture.path, "lib"), join(fixture.path, "alias"), "junction");

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.rootFiles).toEqual(["alias/old.ts"]);
  const result = analyzeExperiment({
    removedPaths: new Set(["lib/old.ts"]),
    files: new Map([["lib/nested/new.ts", "export const added = 1;"]]),
  });
  expect(result.diagnostics).toBeUndefined();
  expect(result.rootFiles).toEqual(["alias/nested/new.ts"]);
});

test.each([
  { kind: "file", link: "alias.ts", target: "generated.ts", file: "generated.ts", imported: "alias.ts", specifier: "./alias" },
  { kind: "junction", link: "alias", target: "generated", file: "generated/value.ts", imported: "alias/value.ts", specifier: "./alias/value" },
] as const)("a virtual addition makes a dangling $kind symlink visible", ({ kind, link, target, file, imported, specifier }) => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, include: ["entry.ts", kind === "file" ? "alias*.ts" : "alias/**/*.ts"] }, {
    "entry.ts": `export { value } from "${specifier}";`,
  });
  symlinkSync(join(fixture.path, target), join(fixture.path, link), kind);

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.rootFiles).toEqual(["entry.ts"]);
  expect(baseline.diagnostics).toEqual([expect.objectContaining({ code: "TS2307", file: "entry.ts" })]);

  const result = analyzeExperiment({ files: new Map([[file, "export const value = 1;"]]) });
  expect(result.diagnostics).toBeUndefined();
  expect(result.rootFiles).toEqual([imported, "entry.ts"]);
  expect(result.sourceFiles).toEqual([imported, "entry.ts"]);
  expect(existsSync(join(fixture.path, target))).toBe(false);
  expect(analyzeExperiment({})).toEqual(baseline);
});

test("deleting a file symlink leaves edits to its target accessible", () => {
  using fixture = createTempDirectory("experiment");
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, files: ["entry.ts"] }, {
    "lib/value.ts": "export const value = 1;",
    "entry.ts": [
      'import { value } from "./lib/value";',
      'import { value as linked } from "./alias/link";',
      "export const total = value + linked;",
    ].join("\n"),
  });
  symlinkSync(join(fixture.path, "lib"), join(fixture.path, "alias"), "junction");
  symlinkSync(join(fixture.path, "lib/value.ts"), join(fixture.path, "lib/link.ts"));

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.diagnostics).toBeUndefined();
  const result = analyzeExperiment({
    removedPaths: new Set(["lib/link.ts"]),
    files: new Map([["lib/value.ts", "export const added = 1;"]]),
  });
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2305", line: 1 }),
    expect.objectContaining({ code: "TS2307", line: 2 }),
  ]);
});

test.each(["file", "directory"])("removing an intermediate %s symlink breaks only imports through the chain", kind => {
  using fixture = createTempDirectory("experiment");
  const throughChain = kind === "file" ? "./first" : "./first/value";
  const configPath = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, files: ["entry.ts"] }, {
    "entry.ts": [
      'import { value } from "./lib/value";',
      `import { value as linked } from "${throughChain}";`,
      "export const total = value + linked;",
    ].join("\n"),
    "lib/value.ts": "export const value = 1;",
  });
  const second = kind === "file" ? "second.ts" : "second";
  if (kind === "file") {
    symlinkSync("lib/value.ts", join(fixture.path, second), "file");
    symlinkSync(second, join(fixture.path, "first.ts"), "file");
  } else {
    symlinkSync(join(fixture.path, "lib"), join(fixture.path, second), "junction");
    symlinkSync(join(fixture.path, second), join(fixture.path, "first"), "junction");
  }

  const { baseline, analyzeExperiment } = createTypeScriptExperimentSession(configPath);
  expect(baseline.diagnostics).toBeUndefined();
  const result = analyzeExperiment({
    removedPaths: new Set([second]),
    files: new Map([["lib/value.ts", "export const value = 9;"]]),
  });
  expect(result.sourceFiles).toEqual(["entry.ts", "lib/value.ts"]);
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "TS2307", file: "entry.ts", line: 2 }),
  ]);
  expect(result.nodes).toContainEqual(expect.objectContaining({ id: "variable:lib/value.ts#value", inferredType: "9" }));
});

test("editing MDX through a symlink discovers only the physical document", () => {
  using fixture = createTempDirectory("mdx-symlink");
  const config = writeTypeScriptProject(fixture.path, { compilerOptions: experimentCompilerOptions, files: ["entry.ts"] }, {
    "entry.ts": "export function read() {}",
    "doc.mdx": "# Intro",
  });
  symlinkSync("doc.mdx", join(fixture.path, "alias.mdx"), "file");
  const session = createTypeScriptExperimentSession(config);
  const edit = "import { read } from './entry'\n\n{read()}";
  const result = session.analyzeExperiment({ files: new Map([["alias.mdx", edit]]) });
  expect(result.nodes.map(node => node.id)).toEqual(["file:doc.mdx", "file:entry.ts", "function:entry.ts#read"]);
  expect(result.edges.filter(edge => edge.kind === "CALLS").map(edge => edge.from)).toEqual(["file:doc.mdx"]);
  expect(result).toEqual(session.analyzeExperiment({ files: new Map([["doc.mdx", edit]]) }));
  expect(session.analyzeExperiment({})).toEqual(session.baseline);
}, 15_000);
