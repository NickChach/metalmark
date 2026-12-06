import { dirname, resolve } from "node:path";
import type { FileSystemCallbacks } from "typescript/fs";
import {
  API, ModuleKind, formatDiagnostics,
  type CreateSnapshotParams, type ModuleResolver, type Project, type ResolvedModule,
} from "typescript/sync";
import { relativeSourcePath } from "../graph/source-identity.ts";
import { projectReportMetadata, type ProjectReportMetadata } from "./typescript-project-diagnostics.ts";

interface ProjectInspection extends ProjectReportMetadata {
  configFiles: string[];
  rootFiles: string[];
  sourceFiles: string[];
  projectReferences: string[];
}

export interface TypeScriptProjectContext {
  configPath: string;
  project: Project;
  sourceFiles: readonly string[];
  readonly reportMetadata: ProjectReportMetadata;
  resolveRequire(specifier: string, containingDirectory: string): ResolvedModule | undefined;
}

export type TypeScriptProjectQuery<T> = (context: TypeScriptProjectContext) => T & (
  Extract<T, PromiseLike<unknown>> extends never ? T : never
);

/**
 * Return data detached from the compiler snapshot, which is disposed when the query returns.
 * Virtual snapshots can return partial results with diagnostics for missing inputs.
 */
export function withTypeScriptProject<T>(
  configFile: string,
  query: TypeScriptProjectQuery<T>,
  fileSystem?: CreateSnapshotParams["fileSystem"],
  hostFileSystem?: FileSystemCallbacks,
): T {
  const configPath = resolve(configFile);

  using api = new API({ runExternalCode: false, fs: hostFileSystem });
  using snapshot = api.createSnapshot({ openProjects: [configPath], ensurePrograms: true, fileSystem });
  const project = snapshot.getConfiguredProject(configPath);
  if (!project) {
    throw new Error(`TypeScript could not open the project configuration at ${configPath}`);
  }

  const { program } = project;
  const configDiagnostics = program.getConfigFileParsingDiagnostics();
  // Removing the last matching source in a virtual snapshot can leave an empty program.
  const fatalConfigDiagnostics = fileSystem
    ? configDiagnostics.filter(({ code }) => code !== 18003) // No inputs found.
    : configDiagnostics;
  if (fatalConfigDiagnostics.length > 0) {
    throw new Error(formatDiagnostics(fatalConfigDiagnostics, api).trimEnd());
  }

  const programDiagnostics = program.getProgramDiagnostics();
  if (!fileSystem) {
    const missingFileDiagnostics = programDiagnostics.filter(({ code }) =>
      code === 6053 || code === 6231, // File not found or path could not be resolved.
    );
    if (missingFileDiagnostics.length > 0) {
      throw new Error(formatDiagnostics(missingFileDiagnostics, api).trimEnd());
    }
  }

  const sourceFiles = program.getSourceFileNames().filter(path => {
    const metadata = program.getSourceFileMetadata(path);
    return !metadata?.isDefaultLibrary && !metadata?.isFromExternalLibrary;
  });

  using resources = new DisposableStack();
  let resolver: ModuleResolver | undefined;
  return query({
    configPath, project, sourceFiles,
    get reportMetadata() {
      return projectReportMetadata(configPath, project, sourceFiles, [...configDiagnostics, ...programDiagnostics]);
    },
    resolveRequire(specifier, containingDirectory) {
      // The program may not have cached resolutions for require calls in TypeScript files.
      resolver ??= resources.use(api.createModuleResolver(program.getCompilerOptions()));
      return resolver.resolveModuleName(specifier, containingDirectory, ModuleKind.CommonJS, { snapshot }).resolvedModule;
    },
  });
}

export function collectTypeScriptProjectInspection({
  configPath, project, sourceFiles, reportMetadata,
}: TypeScriptProjectContext): ProjectInspection {
  const { program, parsedCommandLine } = project;
  const projectDirectory = dirname(configPath);
  const relativePaths = (paths: readonly string[]) => paths.map(path => relativeSourcePath(projectDirectory, path)).sort();

  return {
    ...reportMetadata,
    configFiles: relativePaths(program.getConfigFileNames()),
    rootFiles: relativePaths(parsedCommandLine.fileNames),
    sourceFiles: relativePaths(sourceFiles),
    projectReferences: relativePaths(parsedCommandLine.projectReferences?.map(({ path }) => path) ?? []),
  };
}

export function inspectTypeScriptProject(configFile: string): ProjectInspection {
  return withTypeScriptProject(configFile, collectTypeScriptProjectInspection);
}
