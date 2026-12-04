import type { Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

interface FileSystemProbe {
  directoryEntries(path: string): { files: readonly string[]; directories: readonly string[]; symlinks: readonly string[] } | undefined;
  stat(path: string): Pick<Stats, "ctimeMs"> | undefined;
}

function captureDirectoryNames(projectDirectory: string, directoryEntries: FileSystemProbe["directoryEntries"]) {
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

export interface BaselineChange {
  path: string;
  unverifiedLookup?: string;
}

export function createFirstLookupCheck(projectDirectory: string, { directoryEntries, stat }: FileSystemProbe) {
  const startedAt = Date.now();
  const namesByDirectory = captureDirectoryNames(projectDirectory, directoryEntries);

  return (path: string): BaselineChange | undefined => {
    const stats = stat(path);
    if (stats) return Math.floor(stats.ctimeMs) > startedAt ? { path } : undefined;

    for (let missing = path; ;) {
      const parent = dirname(missing);
      if (parent === missing) return;
      const names = namesByDirectory.get(parent);
      if (names) return names.has(basename(missing)) ? { path: missing } : undefined;

      const parentStats = stat(parent);
      if (parentStats) {
        if (Math.floor(parentStats.ctimeMs) > startedAt) return { path: parent, unverifiedLookup: path };
        return;
      }
      missing = parent;
    }
  };
}
