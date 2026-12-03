import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { serverFS, type FileSystemCallbacks, type FileSystemEntries } from "typescript/fs";

function readAvailable<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code && ["ENOENT", "ENOTDIR", "EISDIR", "ELOOP", "EACCES", "EPERM"].includes(code)) return undefined;
    throw error;
  }
}

function diskStat(path: string) {
  return readAvailable(() => statSync(path));
}

function directoryEntries(path: string): FileSystemEntries {
  const files: string[] = [];
  const directories: string[] = [];
  const symlinks: string[] = [];
  for (const entry of readAvailable(() => readdirSync(path, { withFileTypes: true })) ?? []) {
    const symlink = entry.isSymbolicLink();
    const target = symlink ? diskStat(join(path, entry.name)) : entry;
    if (target?.isDirectory()) directories.push(entry.name);
    else if (target?.isFile()) files.push(entry.name);
    else continue;
    if (symlink) symlinks.push(entry.name);
  }
  return { files: files.sort(), directories: directories.sort(), symlinks: symlinks.sort() };
}

function readBytes(path: string): Buffer | undefined {
  if (diskStat(path)?.isFile()) return readAvailable(() => readFileSync(path));
}

function sourceText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder().decode(bytes);
}

function fileDigest(bytes: Buffer | undefined): string | undefined {
  return bytes && createHash("sha256").update(bytes).digest("hex");
}

/** Record host inputs, including failed lookups, across all views of a selected project. */
export function trackTypeScriptBaseline(projectDirectory: string) {
  const startedAt = Date.now();
  const checks: { path: string; changed: () => boolean }[] = [];
  let changedPath: string | undefined;

  // An ancestor may contain unrelated projects and temporary files. Record its
  // entries so that only the disappearance of a probed child matters.
  const ancestorEntries = new Map<string, ReadonlySet<string>>();
  for (let directory = projectDirectory; ; ) {
    const parent = dirname(directory);
    if (parent === directory) break;
    const { files, directories } = directoryEntries(parent);
    ancestorEntries.set(parent, new Set([...files, ...directories]));
    directory = parent;
  }

  function checkNewPath(path: string): void {
    // A changed import can reach disk inputs the baseline program never opened.
    // For a missing path, the nearest existing parent can reveal a deletion.
    let candidate = path;
    let stats = diskStat(candidate);
    while (!stats) {
      const parent = dirname(candidate);
      if (parent === candidate) return;
      const entries = ancestorEntries.get(parent);
      if (entries) {
        if (entries.has(basename(candidate))) changedPath ??= candidate;
        return;
      }
      candidate = parent;
      stats = diskStat(candidate);
    }
    if (stats && Math.floor(stats.ctimeMs) > startedAt) changedPath ??= candidate;
  }

  function track<T>(
    read: (path: string) => T,
    fingerprint: (value: T) => string | undefined = JSON.stringify,
    checkFirstObservation?: (path: string, value: T) => void,
  ): (path: string) => T {
    const seen = new Map<string, string | undefined>();
    return path => {
      const value = read(path);
      const signature = fingerprint(value);
      if (seen.has(path)) {
        if (signature !== seen.get(path)) changedPath ??= path;
      } else {
        checkFirstObservation?.(path, value);
        seen.set(path, signature);
        checks.push({ path, changed: () => fingerprint(read(path)) !== signature });
      }
      return value;
    };
  }

  const readFile = track(readBytes, fileDigest, checkNewPath);
  const fs: FileSystemCallbacks = {
    readFile(path) {
      const bytes = readFile(path);
      return bytes && sourceText(bytes);
    },
    fileExists: track(path => diskStat(path)?.isFile() ?? false, undefined, checkNewPath),
    directoryExists: track(path => diskStat(path)?.isDirectory() ?? false, undefined, (path, exists) => {
      if (!exists) checkNewPath(path);
    }),
    getAccessibleEntries: track(directoryEntries, undefined, checkNewPath),
    realpath: track(path => readAvailable(() => realpathSync.native(path)) ?? path),
    stat: track(path => {
      const stats = diskStat(path);
      return stats && { mode: stats.mode, size: stats.size, mtime: stats.mtime };
    }, undefined, checkNewPath),
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };

  return {
    fs,
    verify() {
      changedPath ??= checks.find(({ changed }) => changed())?.path;
      if (changedPath) {
        throw new Error(`The TypeScript project baseline changed on disk at ${changedPath}. Create a new baseline to compare experiments.`);
      }
    },
  };
}
