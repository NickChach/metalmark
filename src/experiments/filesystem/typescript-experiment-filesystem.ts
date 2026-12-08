import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { FileSystemCallbacks } from "typescript/fs";
import type { trackTypeScriptBaseline } from "./typescript-baseline-filesystem.ts";

/** Extend the request layer to paths reached through host directory or file symlinks. */
export function withExperimentOverlay(
  { fs, resolveLinks, readDirectory }: ReturnType<typeof trackTypeScriptBaseline>,
  changes: readonly (readonly [string, string])[],
  removals: ReadonlySet<string>,
): FileSystemCallbacks {
  if (!changes.length && !removals.size) return fs;

  const resolvedDirectories = new Map<string, string>();
  function resolveDirectory(path: string): string {
    const cached = resolvedDirectories.get(path);
    if (cached !== undefined) return cached;

    const parent = dirname(path);
    const directory = parent === path || fs.directoryExists(path)
      ? resolve(fs.realpath(path))
      : join(resolveDirectory(parent), basename(path));
    resolvedDirectories.set(path, directory);
    return directory;
  }

  function resolveEntry(path: string): string {
    return join(resolveDirectory(dirname(path)), basename(path));
  }

  // Removing a symlink removes the entry itself. Edits to existing files
  // follow the link so imports through every alias read the same content.
  const removedEntries = new Set<string>();
  for (const path of removals) {
    fs.stat(path);
    removedEntries.add(resolveEntry(path));
  }

  function isRemoved(path: string): boolean {
    if (!removedEntries.size) return false;
    for (let child = path; ; child = dirname(child)) {
      if (removedEntries.has(child)) return true;
      if (dirname(child) === child) return false;
    }
  }

  function crossesRemovedLink(path: string): boolean {
    return removedEntries.size > 0 && resolveLinks(path).links.some(isRemoved);
  }

  const editedFiles = new Map<string, string>();
  const editedDirectories = new Map<string, { files: Set<string>; directories: Set<string> }>();
  for (const [path, content] of changes) {
    const entry = resolveEntry(path);
    const exists = fs.fileExists(path);
    const target = exists ? resolve(fs.realpath(path)) : entry;
    if (removedEntries.has(entry) || removedEntries.has(target) || crossesRemovedLink(path)) {
      throw new Error(`An experiment cannot both change and remove ${entry}`);
    }
    if (editedFiles.has(target) && editedFiles.get(target) !== content) {
      throw new Error(`An experiment supplies conflicting edits for ${target}`);
    }
    if (exists) fs.readFile(path);
    editedFiles.set(target, content);

    for (let child = target, parent = dirname(child); child !== parent; child = parent, parent = dirname(child)) {
      const entries = editedDirectories.get(parent) ?? { files: new Set<string>(), directories: new Set<string>() };
      const names = child === target ? entries.files : entries.directories;
      names.add(basename(child));
      editedDirectories.set(parent, entries);
    }
  }

  function virtualLinkTarget(path: string) {
    const { target, links, requiredDirectories } = resolveLinks(path);
    if (!links.length || target === undefined || (!editedFiles.has(target) && !editedDirectories.has(target))) return undefined;
    if (requiredDirectories.some(directory =>
      !editedDirectories.has(directory) && (isRemoved(directory) || !fs.directoryExists(directory))
    )) return undefined;
    return target;
  }

  function overlayPath(path: string) {
    if (!isAbsolute(path)) return { target: path, removed: false };
    path = resolve(path);
    const entry = resolveEntry(path);
    const realpath = fs.realpath(path);
    let target = realpath === path ? entry : resolve(realpath);
    if (crossesRemovedLink(path)) return { target, removed: true };
    if (realpath === path && !editedFiles.has(entry) && !editedDirectories.has(entry)) {
      target = virtualLinkTarget(path) ?? entry;
    }
    return {
      target,
      removed: isRemoved(entry) || (target !== entry && isRemoved(target)),
      content: editedFiles.get(target),
      additions: editedDirectories.get(target),
    };
  }

  return {
    ...fs,
    fileExists(path) {
      const { content, removed } = overlayPath(path);
      return content !== undefined || (!removed && fs.fileExists(path));
    },
    directoryExists(path) {
      const { additions, removed } = overlayPath(path);
      return !!additions || (!removed && fs.directoryExists(path));
    },
    readFile(path) {
      const { content, removed } = overlayPath(path);
      return content ?? (removed ? undefined : fs.readFile(path));
    },
    stat(path) {
      const { content, additions, removed } = overlayPath(path);
      const original = removed ? undefined : fs.stat(path);
      if (content !== undefined) {
        return { mode: original?.mode ?? 0o100644, size: Buffer.byteLength(content), mtime: original?.mtime ?? new Date(0) };
      }
      if (!original && additions) return { mode: 0o40755, size: 0, mtime: new Date(0) };
      return original;
    },
    realpath(path) {
      const { target, content, additions, removed } = overlayPath(path);
      return removed && content === undefined && !additions ? path : target;
    },
    getAccessibleEntries(path) {
      const { additions, removed } = overlayPath(path);
      const entries = removed ? { files: [], directories: [], symlinks: [], danglingSymlinks: [] } : readDirectory(path);
      const visible = (name: string) => {
        if (!removedEntries.size) return true;
        const entry = overlayPath(join(path, name));
        return !entry.removed || entry.content !== undefined || !!entry.additions;
      };
      const files = new Set([...entries.files.filter(visible), ...(additions?.files ?? [])]);
      const directories = new Set([...entries.directories.filter(visible), ...(additions?.directories ?? [])]);
      const symlinks = entries.symlinks.filter(visible);
      for (const name of entries.danglingSymlinks) {
        if (files.has(name) || directories.has(name)) continue;
        const linked = overlayPath(join(path, name));
        if (linked.content !== undefined) files.add(name);
        else if (linked.additions) directories.add(name);
        else continue;
        symlinks.push(name);
      }
      return {
        files: [...files].sort(),
        directories: [...directories].sort(),
        symlinks: symlinks.sort(),
      };
    },
  };
}
