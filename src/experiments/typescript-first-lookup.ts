import type { Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

interface FileSystemProbe {
  directoryEntries(path: string): { files: readonly string[]; directories: readonly string[]; symlinks: readonly string[] } | undefined;
  stat(path: string): Pick<Stats, "ctimeMs"> | undefined;
  linkStat(path: string): Pick<Stats, "ctimeMs"> | undefined;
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

export function createFirstLookupCheck(projectDirectory: string, { directoryEntries, stat, linkStat }: FileSystemProbe) {
  const startedAt = Date.now();
  const namesByDirectory = captureDirectoryNames(projectDirectory, directoryEntries);
  const changedSinceStart = (ctimeMs: number) => Math.floor(ctimeMs) > startedAt;

  function linkChange(path: string): BaselineChange | undefined {
    for (let child = path, parent = dirname(child); child !== parent; child = parent, parent = dirname(child)) {
      const link = linkStat(child);
      if (link && changedSinceStart(link.ctimeMs)) return { path: child };
    }
  }

  function firstLookupChange(path: string): BaselineChange | undefined {
    const stats = stat(path);
    if (stats) {
      if (changedSinceStart(stats.ctimeMs)) return { path };

      // A directory can move into this path without changing its descendants' timestamps.
      for (let child = path, parent = dirname(child); child !== parent; child = parent, parent = dirname(child)) {
        const names = namesByDirectory.get(parent);
        if (names) {
          if (!names.has(basename(child))) return { path: child };
        } else if (child !== path) {
          const ancestor = stat(child);
          if (ancestor && changedSinceStart(ancestor.ctimeMs)) return { path: child, unverifiedLookup: path };
        }
      }
      return;
    }

    for (let missing = path; ;) {
      const parent = dirname(missing);
      if (parent === missing) return;
      const names = namesByDirectory.get(parent);
      if (names) return names.has(basename(missing)) ? { path: missing } : undefined;

      const parentStats = stat(parent);
      if (parentStats) {
        if (changedSinceStart(parentStats.ctimeMs)) return { path: parent, unverifiedLookup: path };
        return;
      }
      missing = parent;
    }
  }
  return { firstLookupChange, linkChange };
}
