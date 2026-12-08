import { fileURLToPath } from "node:url";
import { runCli } from "../../fixtures/run-cli.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

const cli = fileURLToPath(new URL("../../../dist/cli.js", import.meta.url));
const compiler = fileURLToPath(new URL("../../../node_modules/typescript/bin/tsc", import.meta.url));

export const defaultConfig = '{"compilerOptions":{"strict":true,"module":"esnext"},"include":["**/*.ts"]}';

type Files = Readonly<Record<string, string>>;

export interface ProjectEdit {
  baseline: Files;
  modified: Files;
  args: readonly string[];
  configText?: string;
}

export function createProjectPair({ baseline, modified, configText = defaultConfig }: ProjectEdit) {
  using resources = new DisposableStack();
  const before = resources.use(createTempDirectory("phase-ii-before"));
  const after = resources.use(createTempDirectory("phase-ii-after"));
  const configPath = writeTypeScriptProject(before.path, configText, baseline);
  writeTypeScriptProject(after.path, configText, { ...baseline, ...modified });
  const fixtures = resources.move();
  return { before: before.path, after: after.path, configPath, [Symbol.dispose]: () => fixtures.dispose() };
}

export function runBuiltProjectCommand(cwd: string, command: string, args: readonly string[] = []) {
  return runCli(cli, cwd, [command, "--project", "tsconfig.json", ...args], 20_000);
}

export function runCompiler(cwd: string) {
  return runCli(compiler, cwd, ["--noEmit", "--pretty", "false", "--project", "tsconfig.json"], 20_000);
}
