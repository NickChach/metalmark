import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RootedDirectoryPath, RootedFilePath } from "typescript/ast";
import { serverFS } from "typescript/fs";
import { fileNode, relativeSourcePath } from "../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../project/typescript-project-diagnostics.ts";
import { projectMdx } from "./mdx-projection.ts";

function readOptional<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

function insideDirectory(directory: string, path: string) {
  const subpath = relative(directory, path);
  return !isAbsolute(subpath) && subpath !== ".." && !subpath.startsWith(`..${sep}`);
}

function* discoverMdx(
  { configPath, project, fileSystem, hostFileSystem }: TypeScriptProjectContext,
) {
  if (project.parsedCommandLine.fileNames.length === 0 && project.parsedCommandLine.projectReferences?.length) return;
  const root = dirname(configPath);
  const { outDir, declarationDir } = project.program.getCompilerOptions();
  const outputDirectories = [outDir, declarationDir].filter(path => path !== undefined).filter(path => path !== root);
  const removed = (fileSystem?.removedPaths ?? []).map(path => resolve(root, path));
  const list = hostFileSystem?.getAccessibleEntries ?? serverFS.useOS;
  const read = hostFileSystem?.readFile ?? serverFS.useOS;
  const exists = hostFileSystem?.fileExists ?? serverFS.useOS;
  const excludedName = (name: string) => name.startsWith(".") || ["node_modules", "bower_components", "jspm_packages"].includes(name);
  function inScope(path: string) {
    return insideDirectory(root, path) && !relative(root, path).split(sep).some(excludedName)
      && !outputDirectories.some(directory => insideDirectory(directory, path))
      && !removed.some(directory => insideDirectory(directory, path));
  }
  const paths = new Set<string>();
  const virtual = new Map(Object.entries(fileSystem?.files ?? {}).map(([path, text]) => [resolve(root, path), text]));
  for (const path of virtual.keys()) {
    if (path.endsWith(".mdx") && inScope(path)) paths.add(path);
  }

  if (fileSystem?.kind !== "full") {
    const pending = [root];
    for (let directory = pending.pop(); directory; directory = pending.pop()) {
      if (!inScope(directory)) continue;
      const hostEntries = typeof list === "function" ? list(directory as RootedDirectoryPath) : list;
      let files: readonly string[];
      let directories: readonly string[];
      if (hostEntries === serverFS.error) throw new Error(`Could not list MDX sources in ${directory}`);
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
        const path = join(directory, name);
        if (name.endsWith(".mdx") && inScope(path)) paths.add(path);
      }
      for (const name of directories) {
        const path = join(directory, name);
        if (inScope(path)) pending.push(path);
      }
    }
  }

  for (const path of [...paths].sort()) {
    const hostText = virtual.get(path) ?? (typeof read === "function" ? read(path as RootedFilePath) : read);
    if (hostText === serverFS.error) throw new Error(`Could not read MDX source ${path}`);
    const text = hostText === serverFS.useOS ? readOptional(() => readFileSync(path, "utf8")) : hostText;
    if (text === undefined) continue;
    const projectedPath = `${path}.tsx`;
    const collision = virtual.has(projectedPath) || hasHostCollision(projectedPath);
    yield { path, text: text.replace(/^\uFEFF/u, ""), projectedPath, collision };
  }

  function hasHostCollision(path: string) {
    if (fileSystem?.kind === "full" || !inScope(path)) return false;
    const value = typeof exists === "function" ? exists(path as RootedFilePath) : exists;
    if (value === serverFS.error) throw new Error(`Could not check the MDX projection path ${path}`);
    return value === serverFS.useOS ? readOptional(() => statSync(path)) !== undefined : value;
  }
}

export function collectMdxDocuments(context: TypeScriptProjectContext) {
  const directory = dirname(context.configPath);
  const diagnostics: ProjectDiagnostic[] = [];
  const nodes = [];
  const projections = [];
  for (const { path, text, projectedPath, collision } of discoverMdx(context)) {
    const file = relativeSourcePath(directory, path);
    nodes.push(fileNode(file));
    if (collision) {
      diagnostics.push({
        code: "MDX_PROJECTION_COLLISION", severity: "warning", file,
        message: `MDX analysis could not use ${relativeSourcePath(directory, projectedPath)} because that path already exists.`,
      });
      continue;
    }
    try {
      projections.push({ ...projectMdx(text), file, path, projectedPath, projectedFile: relativeSourcePath(directory, projectedPath) });
    } catch (error) {
      if (!(error instanceof Error) || error.constructor.name !== "VFileMessage") throw error;
      const { place, ruleId } = error as Error & {
        place?: { start?: { line: number; column: number }; line?: number; column?: number };
        ruleId?: string;
      };
      // The parser puts the opening tag's location in the message when it hits EOF.
      const location = ruleId === "end-tag-mismatch" ? /\((\d+):(\d+)-\d+:\d+\)/u.exec(error.message) : null;
      const line = place?.start?.line ?? place?.line ?? (location ? Number(location[1]) : undefined);
      const column = place?.start?.column ?? place?.column ?? (location ? Number(location[2]) : undefined);
      diagnostics.push({ code: "MDX_PARSE_ERROR", severity: "error", file, message: error.message, line, column });
    }
  }
  return { nodes, projections, diagnostics };
}

export type MdxProjection = ReturnType<typeof collectMdxDocuments>["projections"][number];
