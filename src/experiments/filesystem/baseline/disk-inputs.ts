import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

function readAvailable<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code && ["ENOENT", "ENOTDIR", "EISDIR", "ELOOP", "EACCES", "EPERM"].includes(code)) return undefined;
    throw error;
  }
}

export function diskStat(path: string) {
  return readAvailable(() => statSync(path));
}

export function directoryEntries(path: string) {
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

export function readBytes(path: string): Buffer | undefined {
  if (diskStat(path)?.isFile()) return readAvailable(() => readFileSync(path));
}

export function readSymlink(path: string) {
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

export function sourceText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder().decode(bytes);
}

export function fileDigest(bytes: Buffer | undefined): string | undefined {
  return bytes && createHash("sha256").update(bytes).digest("hex");
}

export function physicalPath(path: string): string {
  return readAvailable(() => realpathSync.native(path)) ?? path;
}
