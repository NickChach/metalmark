import { join } from "node:path";
import type { FileSystemCallbacks } from "typescript/fs";
import type { trackTypeScriptBaseline } from "../baseline/track-baseline.ts";
import { createOverlayPaths } from "./overlay-paths.ts";

/** Extend the request layer to paths reached through host directory or file symlinks. */
export function withExperimentOverlay(
  host: ReturnType<typeof trackTypeScriptBaseline>,
  changes: readonly (readonly [string, string])[],
  removals: ReadonlySet<string>,
): FileSystemCallbacks {
  const { fs, readDirectory } = host;
  if (!changes.length && !removals.size) return fs;

  const { overlayPath, hasRemovals } = createOverlayPaths(host, changes, removals);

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
        if (!hasRemovals) return true;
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
