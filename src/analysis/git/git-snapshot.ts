import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { insideDirectory, readOptional } from "../../project/compiler.ts";
import { runGit } from "./git-repository.ts";

interface SnapshotEntry {
  symlink: boolean;
  read(): string;
}

export function gitSnapshots(root: string) {
  const blobs = new Map<string, string>();
  const git = (args: string[], env?: Record<string, string>) => runGit(root, args, { env });
  const tree = (revision: string) => git(["rev-parse", "--verify", "--end-of-options", `${revision}^{tree}`]).trim();

  function readBlob(oid: string, env?: Record<string, string>) {
    let text = blobs.get(oid);
    if (text === undefined) {
      text = git(["cat-file", "blob", oid], env);
      blobs.set(oid, text);
    }
    return text;
  }

  function fromGit(records: string, fromIndex: boolean, env?: Record<string, string>) {
    const files = new Map<string, SnapshotEntry>();
    for (const record of records.split("\0")) {
      if (!record) continue;
      const tab = record.indexOf("\t");
      const [mode, typeOrOid, oidOrStage] = record.slice(0, tab).split(" ");
      const path = record.slice(tab + 1);
      if (fromIndex && oidOrStage !== "0") throw new Error(`The Git index has unmerged entries for ${path}.`);
      // Gitlinks name a different repository. They do not contain source in this tree.
      if (mode === "160000") continue;
      const oid = fromIndex ? typeOrOid : oidOrStage;
      files.set(join(root, path), { symlink: mode === "120000", read: () => readBlob(oid, env) });
    }
    return snapshotFileSystem(root, files);
  }

  function revision(treeId: string) {
    return fromGit(git(["ls-tree", "-r", "-z", treeId]), false);
  }

  return {
    tree,
    revision,
    select(name: string) {
      if (name === "INDEX") return { snapshot: this.index(), revision: name };
      if (name === "WORKTREE") return { snapshot: this.worktree(), revision: name };
      const treeId = tree(name);
      return { snapshot: revision(treeId), revision: name, tree: treeId };
    },
    index() {
      return fromGit(git(["ls-files", "--stage", "-z"]), true);
    },
    worktree() {
      const files = new Map<string, SnapshotEntry>();
      const paths = new Set(git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0"));
      for (const name of paths) {
        if (!name) continue;
        const path = join(root, name);
        let stat;
        try {
          stat = lstatSync(path);
        } catch (error) {
          if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
          throw error;
        }
        const symlink = stat.isSymbolicLink();
        if (!symlink && !stat.isFile()) continue;
        let text: string | undefined;
        files.set(path, { symlink, read: () => text ??= symlink ? readlinkSync(path) : readFileSync(path, "utf8") });
      }
      return snapshotFileSystem(root, files);
    },
    patch(treeId: string, patchFile: string, scratch: string) {
      // Both the index and any blobs written by apply belong to the comparison.
      const objects = join(scratch, "objects");
      const originalObjects = git(["rev-parse", "--path-format=absolute", "--git-path", "objects"]).replace(/\r?\n$/u, "");
      mkdirSync(join(objects, "info"), { recursive: true });
      writeFileSync(join(objects, "info", "alternates"), originalObjects + "\n");
      const env = { GIT_INDEX_FILE: join(scratch, "index"), GIT_OBJECT_DIRECTORY: objects };
      git(["read-tree", treeId], env);
      git(["apply", "--cached", "--whitespace=nowarn", "--", resolve(patchFile)], env);
      return fromGit(git(["ls-files", "--stage", "-z"], env), true, env);
    },
  };
}

export type GitSnapshot = ReturnType<typeof snapshotFileSystem>;

export type SnapshotProject = ReturnType<GitSnapshot["resolveProject"]>;

function snapshotFileSystem(root: string, files: ReadonlyMap<string, SnapshotEntry>) {
  const directories = new Map<string, Set<string>>([[root, new Set()]]);
  for (const path of files.keys()) {
    for (let child = path; child !== root; child = dirname(child)) {
      const directory = dirname(child);
      const entries = directories.get(directory);
      if (entries) {
        entries.add(basename(child));
        break;
      }
      directories.set(directory, new Set([basename(child)]));
    }
  }

  const resolved = new Map<string, string>();
  function follow(path: string, depth = 0): string {
    if (depth === 40 || path === root || !insideDirectory(root, path)) return path;
    const known = resolved.get(path);
    if (known !== undefined) return known;
    const entry = join(follow(dirname(path), depth), basename(path));
    const link = files.get(entry);
    const target = link?.symlink ? follow(resolve(dirname(entry), link.read()), depth + 1) : entry;
    if (!depth) resolved.set(path, target);
    return target;
  }

  // Use the installed dependencies and compiler libraries for all endpoints.
  function useDisk(path: string) {
    if (!insideDirectory(root, path)) return true;
    const parts = relative(root, path).split(sep);
    const dependencyDirectory = parts.indexOf("node_modules");
    if (dependencyDirectory < 0) return false;
    const dependencyRoot = join(root, ...parts.slice(0, dependencyDirectory + 1));
    return !files.has(dependencyRoot) && !directories.has(dependencyRoot);
  }

  const diskStat = (path: string) => readOptional(() => statSync(path));
  const diskFallback = (path: string, target: string) => path === target && useDisk(path);

  function readSnapshot(target: string) {
    const file = files.get(target);
    return file && !file.symlink ? file.read() : undefined;
  }

  const host: FileSystemCallbacks = {
    readFile(path) {
      const target = follow(path);
      if (diskFallback(path, target)) return serverFS.useOS;
      if (useDisk(target) && diskStat(target)?.isFile()) return readOptional(() => readFileSync(target, "utf8"));
      return readSnapshot(target);
    },
    fileExists(path) {
      const target = follow(path);
      if (diskFallback(path, target)) return serverFS.useOS;
      return useDisk(target) ? (diskStat(target)?.isFile() ?? false) : files.get(target)?.symlink === false;
    },
    directoryExists(path) {
      const target = follow(path);
      if (diskFallback(path, target)) return serverFS.useOS;
      return useDisk(target) ? (diskStat(target)?.isDirectory() ?? false) : directories.has(target);
    },
    getAccessibleEntries(path) {
      const directory = follow(path);
      if (diskFallback(path, directory)) return serverFS.useOS;
      if (useDisk(directory)) return diskEntries(directory);

      const entries = emptyEntries();
      for (const name of directories.get(directory) ?? []) {
        const child = join(directory, name);
        const target = follow(child);
        const stat = useDisk(target) ? diskStat(target) : undefined;
        if (directories.has(target) || stat?.isDirectory()) entries.directories.push(name);
        else if (files.get(target)?.symlink === false || stat?.isFile()) entries.files.push(name);
        else continue;
        if (files.get(child)?.symlink) entries.symlinks.push(name);
      }
      return entries;
    },
    realpath(path) {
      const target = follow(path);
      return target === path && useDisk(path) ? serverFS.useOS : target;
    },
    stat(path) {
      const target = follow(path);
      if (diskFallback(path, target)) return serverFS.useOS;
      return useDisk(target) ? diskStat(target) : serverFS.fakeStat;
    },
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };

  // Reports compare repository content. Host fallback is only for compilation.
  function read(path: string) {
    return readSnapshot(follow(path));
  }

  return {
    host,
    read,
    resolveProject(path: string) {
      // Resolve the directory before interpreting inherited configs and parent-relative source paths.
      const directory = follow(dirname(path));
      const configPath = join(directory, basename(path));
      return {
        host, configPath, hasConfig: read(configPath) !== undefined,
        readSource(file: string) {
          return read(resolve(directory, file)) ?? "";
        },
        hasDependencyOverrides() {
          for (const file of files.keys()) {
            if (relative(root, file).split(sep).includes("node_modules")) return true;
          }
          return false;
        },
      };
    },
  };

  function emptyEntries() {
    return { files: [] as string[], directories: [] as string[], symlinks: [] as string[] };
  }

  function diskEntries(directory: string) {
    const entries = emptyEntries();
    for (const entry of readOptional(() => readdirSync(directory, { withFileTypes: true })) ?? []) {
      const symlink = entry.isSymbolicLink();
      const stat = symlink ? diskStat(join(directory, entry.name)) : entry;
      if (stat?.isDirectory()) entries.directories.push(entry.name);
      else if (stat?.isFile()) entries.files.push(entry.name);
      else continue;
      if (symlink) entries.symlinks.push(entry.name);
    }
    return entries;
  }
}
