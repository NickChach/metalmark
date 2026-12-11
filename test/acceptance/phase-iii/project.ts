import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

const cli = fileURLToPath(new URL("../../../dist/cli.js", import.meta.url));

export function project(dir: string, files: Record<string, string>) {
  writeTypeScriptProject(dir, {
    compilerOptions: { strict: true, types: [], module: "esnext", moduleResolution: "bundler" },
    include: ["**/*.ts"],
  }, files);
}

export function git(dir: string, ...args: string[]) {
  return execFileSync("git", [
    "-c", "user.name=Metalmark fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
}

export function commitBaseline(dir: string) {
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "baseline");
}

export function command(dir: string, name: string, args: string[] = []) {
  const result = runCli(cli, dir, [name, "--project", "tsconfig.json", ...args], 30_000);
  assert.equal(result.status, 0, result.stderr.trim().split("\n")[0] || String(result.signal));
  return JSON.parse(result.stdout);
}
