import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

export function runGit(directory: string, args: string[], options: { env?: Record<string, string>; allowDifference?: boolean } = {}) {
  const { status, signal, stdout, stderr, error } = spawnSync("git", args, {
    cwd: directory,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...options.env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (error) throw error;
  if (status !== 0 && !(options.allowDifference && status === 1)) {
    throw new Error(stderr.trim() || `git ${args[0]} failed (${signal ?? status}).`);
  }
  return stdout;
}

export function openGitProject(configFile: string) {
  const requestedPath = resolve(configFile);
  let directory = dirname(requestedPath);
  while (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    directory = dirname(directory);
  }
  const location = realpathSync(directory);
  const root = runGit(location, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/u, "");
  const configPath = resolve(location, relative(directory, requestedPath));
  return { root, configPath };
}
