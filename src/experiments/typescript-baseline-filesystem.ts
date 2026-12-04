import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";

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

function directoryEntries(path: string) {
  const entries = readAvailable(() => readdirSync(path, { withFileTypes: true }));
  if (!entries) return;

  const files: string[] = [];
  const directories: string[] = [];
  const symlinks: string[] = [];
  for (const entry of entries) {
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

function captureDirectoryNames(projectDirectory: string): ReadonlyMap<string, ReadonlySet<string>> {
  const namesByDirectory = new Map<string, ReadonlySet<string>>();
  function capture(directory: string) {
    const entries = directoryEntries(directory);
    if (entries) namesByDirectory.set(directory, new Set([...entries.files, ...entries.directories]));
    return entries;
  }

  // Capture the directories immediately below the project and its parent. This
  // covers common local imports without recursively scanning unrelated trees.
  const parent = dirname(projectDirectory);
  for (const directory of new Set([projectDirectory, parent])) {
    const entries = capture(directory);
    if (!entries) continue;
    for (const name of entries.directories) {
      if (entries.symlinks.includes(name)) continue;
      const child = join(directory, name);
      if (child !== projectDirectory) capture(child);
    }
  }
  for (let directory = parent; dirname(directory) !== directory;) {
    directory = dirname(directory);
    capture(directory);
  }
  return namesByDirectory;
}

interface BaselineChange {
  path: string;
  unverifiedLookup?: string;
}

function firstLookupChange(
  path: string,
  startedAt: number,
  namesByDirectory: ReadonlyMap<string, ReadonlySet<string>>,
): BaselineChange | undefined {
  const stats = diskStat(path);
  if (stats) return Math.floor(stats.ctimeMs) > startedAt ? { path } : undefined;

  for (let missing = path; ;) {
    const parent = dirname(missing);
    if (parent === missing) return;
    const names = namesByDirectory.get(parent);
    if (names) return names.has(basename(missing)) ? { path: missing } : undefined;

    const parentStats = diskStat(parent);
    if (parentStats) {
      if (Math.floor(parentStats.ctimeMs) > startedAt) return { path: parent, unverifiedLookup: path };
      return;
    }
    missing = parent;
  }
}

/** Record host inputs, including failed lookups, across all views of a selected project. */
export function trackTypeScriptBaseline(projectDirectory: string) {
  const startedAt = Date.now();
  const namesByDirectory = captureDirectoryNames(projectDirectory);
  const checks: { path: string; changed: () => boolean }[] = [];
  let change: BaselineChange | undefined;

  function checkFirstLookup(path: string): void {
    change ??= firstLookupChange(path, startedAt, namesByDirectory);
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
        if (signature !== seen.get(path)) change ??= { path };
      } else {
        checkFirstObservation?.(path, value);
        seen.set(path, signature);
        checks.push({ path, changed: () => fingerprint(read(path)) !== signature });
      }
      return value;
    };
  }

  const readFile = track(readBytes, fileDigest, checkFirstLookup);
  const fs: FileSystemCallbacks = {
    readFile(path) {
      const bytes = readFile(path);
      return bytes && sourceText(bytes);
    },
    fileExists: track(path => diskStat(path)?.isFile() ?? false, undefined, checkFirstLookup),
    directoryExists: track(path => diskStat(path)?.isDirectory() ?? false, undefined, (path, exists) => {
      if (!exists) checkFirstLookup(path);
    }),
    getAccessibleEntries: track(path => directoryEntries(path) ?? {
      files: [], directories: [], symlinks: [],
    }, undefined, checkFirstLookup),
    realpath: track(path => readAvailable(() => realpathSync.native(path)) ?? path),
    stat: track(path => {
      const stats = diskStat(path);
      return stats && { mode: stats.mode, size: stats.size, mtime: stats.mtime };
    }, undefined, checkFirstLookup),
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };

  return {
    fs,
    verify() {
      if (!change) {
        const changedInput = checks.find(({ changed }) => changed());
        if (changedInput) change = { path: changedInput.path };
      }
      if (change) {
        const detail = change.unverifiedLookup ? ` Cannot verify whether ${change.unverifiedLookup} was already missing.` : "";
        throw new Error(`The TypeScript project baseline changed on disk at ${change.path}.${detail} Create a new baseline to compare experiments.`);
      }
    },
  };
}
