import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { directoryEntries, diskStat, fileDigest, physicalPath, readBytes, readSymlink, sourceText } from "./disk-inputs.ts";
import { createFirstLookupCheck, type BaselineChange } from "./first-lookup.ts";
import { resolveSymlinkPath } from "./symlink-path.ts";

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
  const realpath = track(physicalPath, undefined, path => {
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
