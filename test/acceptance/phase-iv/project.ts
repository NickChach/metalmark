import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { git } from "../phase-iii/project.ts";

export { createTempDirectory } from "../../fixtures/temp-directory.ts";
export { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
export { commitBaseline, git, project } from "../phase-iii/project.ts";

const cli = fileURLToPath(new URL("../../../dist/cli.js", import.meta.url));

export function invoke(dir: string, args: string[], status = 0) {
  const result = runCli(cli, dir, [...args, "-project", "tsconfig.json"], 60_000);
  const message = result.stderr.trim().split("\n")[0];
  // An unsupported command must never satisfy a case expecting an input error.
  if (/^(unexpected command|unknown option)/iu.test(message)) assert.fail(message);
  assert.equal(result.status, status, message || result.signal || args[0]);
  return result;
}

export function report<T>(dir: string, ...args: string[]): T {
  return JSON.parse(invoke(dir, args).stdout);
}

export function commit(dir: string, message: string, files: Record<string, string>) {
  writeFixtureFiles(dir, files);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD").trim();
}

export function checkout(dir: string) {
  return [
    git(dir, "rev-parse", "HEAD"), git(dir, "symbolic-ref", "HEAD"),
    git(dir, "diff", "--cached", "--binary"), git(dir, "diff", "--binary"), git(dir, "status", "--porcelain"),
  ];
}
