import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { createFirstLookupCheck, type BaselineChange } from "./typescript-first-lookup.ts";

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

/** Record host inputs, including failed lookups, across all views of a selected project. */
export function trackTypeScriptBaseline(projectDirectory: string) {
  const firstLookupChange = createFirstLookupCheck(projectDirectory, { directoryEntries, stat: diskStat });
  const checks: { path: string; changed: () => boolean }[] = [];
  let change: BaselineChange | undefined;

  function checkFirstLookup(path: string): void {
    change ??= firstLookupChange(path);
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
  const realpath = track(path => readAvailable(() => realpathSync.native(path)) ?? path);
  const fileExists = track(path => diskStat(path)?.isFile() ?? false, undefined, checkFirstLookup);
  const fs: FileSystemCallbacks = {
    readFile(path) {
      const bytes = readFile(path);
      return bytes && sourceText(bytes);
    },
    fileExists,
    directoryExists: track(path => diskStat(path)?.isDirectory() ?? false, undefined, (path, exists) => {
      if (!exists) checkFirstLookup(path);
    }),
    getAccessibleEntries: track(path => directoryEntries(path) ?? {
      files: [], directories: [], symlinks: [],
    }, undefined, checkFirstLookup),
    realpath,
    stat: track(path => {
      const stats = diskStat(path);
      return stats && { mode: stats.mode, size: stats.size, mtime: stats.mtime };
    }, undefined, checkFirstLookup),
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };

  return {
    fs,
    withFileEdits(changes: readonly (readonly [string, string])[]): FileSystemCallbacks {
      const edits = new Map<string, string>();
      for (const [path, content] of changes) {
        if (!fileExists(path)) continue;
        const target = realpath(path);
        if (edits.has(target) && edits.get(target) !== content) {
          throw new Error(`An experiment supplies conflicting edits for ${target}`);
        }
        edits.set(target, content);
      }
      if (edits.size === 0) return fs;

      return {
        ...fs,
        readFile(path) {
          const bytes = readFile(path);
          if (!bytes) return;
          // The request layer matches paths literally. Host fallback also needs to
          // serve edits when TypeScript loads the file through another symlink path.
          return edits.get(realpath(path)) ?? sourceText(bytes);
        },
      };
    },
    verify() {
      if (!change) {
        const changedInput = checks.find(({ changed }) => changed());
        if (changedInput) change = { path: changedInput.path };
      }
      if (change) {
        const detail = change.unverifiedLookup ? ` Cannot verify the original state of ${change.unverifiedLookup}.` : "";
        throw new Error(`The TypeScript project baseline changed on disk at ${change.path}.${detail} Create a new baseline to compare experiments.`);
      }
    },
  };
}
