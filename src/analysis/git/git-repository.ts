import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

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

export function hasGitHead(directory: string) {
  try {
    runGit(directory, ["rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

export function openGitProject(configFile: string) {
  const requestedPath = resolve(configFile);
  // Keep the path inside the repository lexical. A directory link in the
  // checkout may point somewhere different from the one in a selected tree.
  const ancestors: string[] = [];
  for (let path = dirname(requestedPath); dirname(path) !== path; path = dirname(path)) {
    ancestors.push(path);
  }
  let directory: string | undefined;
  for (const path of ancestors.reverse()) {
    // Once inside a worktree, a link belongs to the selected snapshot.
    // Looking for .git through it could switch to a different repository.
    if (directory && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) break;
    if (existsSync(join(path, ".git"))) directory = path;
  }
  if (!directory) {
    // Git can also discover a worktree through environment configuration.
    directory = dirname(requestedPath);
    while (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) directory = dirname(directory);
  }
  const location = realpathSync(directory);
  const root = runGit(location, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/u, "");
  const configPath = resolve(location, relative(directory, requestedPath));
  return { root, configPath };
}
