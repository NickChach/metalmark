import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RootedDirectoryPath, RootedFilePath } from "typescript/ast";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import type { CreateSnapshotParams } from "typescript/sync";

export function readOptional<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

export function insideDirectory(directory: string, path: string) {
  const subpath = relative(directory, path);
  return !isAbsolute(subpath) && subpath !== ".." && !subpath.startsWith(`..${sep}`);
}

export function projectFiles(root: string, host: FileSystemCallbacks | undefined, layer?: CreateSnapshotParams["fileSystem"]) {
  const virtual = new Map(Object.entries(layer?.files ?? {}).map(([path, text]) => [resolve(root, path), text]));
  const removed = (layer?.removedPaths ?? []).map(path => resolve(root, path));
  function sourceFor(path: string) {
    if (virtual.has(path)) return "virtual";
    if (layer?.kind === "full" || removed.some(directory => insideDirectory(directory, path))) return "hidden";
    return "host";
  }

  const list = host?.getAccessibleEntries ?? serverFS.useOS;
  const read = host?.readFile ?? serverFS.useOS;
  const exists = host?.fileExists ?? serverFS.useOS;

  function* paths(extension: string, inScope: (path: string) => boolean) {
    for (const path of virtual.keys()) {
      if (path.endsWith(extension) && inScope(path)) yield path;
    }
    const pending = [root];
    for (let directory = pending.pop(); directory; directory = pending.pop()) {
      if (sourceFor(directory) !== "host" || !inScope(directory)) continue;
      const hostEntries = typeof list === "function" ? list(directory as RootedDirectoryPath) : list;
      let files: readonly string[];
      let directories: readonly string[];
      if (hostEntries === serverFS.error) throw new Error(`Could not list sources in ${directory}`);
      if (hostEntries === serverFS.useOS) {
        const entries = readOptional(() => readdirSync(directory, { withFileTypes: true })) ?? [];
        files = entries.filter(entry => entry.isFile()).map(entry => entry.name);
        directories = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
      } else {
        const links = new Set(hostEntries.symlinks);
        files = hostEntries.files.filter(name => !links.has(name));
        directories = hostEntries.directories.filter(name => !links.has(name));
      }
      for (const name of files) {
        if (!name.endsWith(extension)) continue;
        const path = join(directory, name);
        if (sourceFor(path) === "host" && inScope(path)) yield path;
      }
      for (const name of directories) pending.push(join(directory, name));
    }
  }

  function readFile(path: string) {
    const source = sourceFor(path);
    if (source === "virtual") return virtual.get(path);
    if (source === "hidden") return undefined;
    const value = typeof read === "function" ? read(path as RootedFilePath) : read;
    if (value === serverFS.error) throw new Error(`Could not read source ${path}`);
    return value === serverFS.useOS ? readOptional(() => readFileSync(path, "utf8")) : value;
  }

  function fileExists(path: string) {
    const source = sourceFor(path);
    if (source !== "host") return source === "virtual";
    const value = typeof exists === "function" ? exists(path as RootedFilePath) : exists;
    if (value === serverFS.error) throw new Error(`Could not check source path ${path}`);
    return value === serverFS.useOS ? readOptional(() => statSync(path)) !== undefined : value;
  }

  return { paths, readFile, fileExists };
}
