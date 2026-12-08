import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { createFirstLookupCheck, type BaselineChange } from "./typescript-first-lookup.ts";
import { resolveSymlinkPath } from "./typescript-symlink-path.ts";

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
  const danglingSymlinks: string[] = [];
  for (const entry of entries) {
    const symlink = entry.isSymbolicLink();
    const target = symlink ? diskStat(join(path, entry.name)) : entry;
    if (target?.isDirectory()) directories.push(entry.name);
    else if (target?.isFile()) files.push(entry.name);
    else {
      if (symlink && !target) danglingSymlinks.push(entry.name);
      continue;
    }
    if (symlink) symlinks.push(entry.name);
  }
  return {
    files: files.sort(), directories: directories.sort(), symlinks: symlinks.sort(), danglingSymlinks: danglingSymlinks.sort(),
  };
}

function readBytes(path: string): Buffer | undefined {
  if (diskStat(path)?.isFile()) return readAvailable(() => readFileSync(path));
}

function readSymlink(path: string) {
  return readAvailable(() => {
    const entry = lstatSync(path);
    if (!entry.isSymbolicLink()) return;
    try {
      return { target: readlinkSync(path), ctimeMs: entry.ctimeMs };
    } catch (error) {
      // The entry can be replaced with a regular file between lstat and readlink.
      if ((error as NodeJS.ErrnoException).code !== "EINVAL") throw error;
    }
  });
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
  const { firstLookupChange, linkChange } = createFirstLookupCheck(projectDirectory, {
    directoryEntries,
    stat: diskStat,
  });
  const checks: { path: string; changed: () => boolean }[] = [];
  let change: BaselineChange | undefined;

  function checkFirstLookup(path: string): void {
    change ??= firstLookupChange(path);
    realpath(path);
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

  const readLink = track(readSymlink, undefined, (path, link) => { change ??= linkChange(path, link); });
  const observedLinks = new Map<string, string | undefined>();
  const observedResolutions = new Map<string, ReturnType<typeof resolveSymlinkPath>>();
  function resolveLinks(path: string) {
    const observed = observedResolutions.get(path);
    if (observed) return observed;

    const resolution = resolveSymlinkPath(path, entry => {
      if (!observedLinks.has(entry)) observedLinks.set(entry, readLink(entry)?.target);
      return observedLinks.get(entry);
    });
    observedResolutions.set(path, resolution);
    return resolution;
  }

  const readFile = track(readBytes, fileDigest, checkFirstLookup);
  const realpath = track(path => readAvailable(() => realpathSync.native(path)) ?? path, undefined, path => {
    resolveLinks(path);
  });
  const fileExists = track(path => diskStat(path)?.isFile() ?? false, undefined, checkFirstLookup);
  const readDirectory = track(path => directoryEntries(path) ?? {
    files: [], directories: [], symlinks: [], danglingSymlinks: [],
  }, undefined, checkFirstLookup);
  const fs = {
    readFile(path: string) {
      const bytes = readFile(path);
      return bytes && sourceText(bytes);
    },
    fileExists,
    directoryExists: track(path => diskStat(path)?.isDirectory() ?? false, undefined, (path, exists) => {
      if (!exists) checkFirstLookup(path);
    }),
    getAccessibleEntries(path) {
      const { files, directories, symlinks } = readDirectory(path);
      return { files, directories, symlinks };
    },
    realpath,
    stat: track(path => {
      const stats = diskStat(path);
      return stats && { mode: stats.mode, size: stats.size, mtime: stats.mtime };
    }, undefined, checkFirstLookup),
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  } satisfies FileSystemCallbacks;

  return {
    fs,
    resolveLinks,
    readDirectory,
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
