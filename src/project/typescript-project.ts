import { dirname, resolve } from "node:path";
import { createFileSystemLayer, type FileSystemCallbacks, type RequestFileEntries } from "typescript/fs";
import {
  API, formatDiagnostics,
  type CreateSnapshotParams, type ModuleResolver, type Project, type ResolvedModule, type ResolutionMode,
} from "typescript/sync";
import { relativeSourcePath } from "../graph/source-identity.ts";
import { projectFiles } from "./project-files.ts";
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
  readonly files: ReturnType<typeof projectFiles>;
  resolveModule(specifier: string, containingDirectory: string, mode: ResolutionMode): ResolvedModule | undefined;
  withAdditionalSources<T>(files: RequestFileEntries, query: TypeScriptProjectQuery<T>): T;
}

export type TypeScriptProjectQuery<T> = (context: TypeScriptProjectContext) => T & (
  Extract<T, PromiseLike<unknown>> extends never ? T : never
);

function startCompiler(fs?: FileSystemCallbacks) {
  try {
    return new API({ runExternalCode: false, fs });
  } catch (error) {
    const platform = `${process.platform}-${process.arch}`;
    if (error instanceof Error && (error.message.startsWith(`Unable to resolve @typescript/typescript-${platform}.`)
      || error.message.startsWith("Executable not found: "))) {
      throw new Error(
        `${error.message}\nMetalmark could not find the native TypeScript compiler for ${platform}. ` +
        "Check that TypeScript supports this platform and reinstall with npm optional dependencies enabled (--include=optional).",
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * Return data detached from the compiler snapshot, which is disposed when the query returns.
 * Virtual snapshots can return partial results with diagnostics for missing inputs.
 */
export function withTypeScriptProject<T>(
  configFile: string,
  query: TypeScriptProjectQuery<T>,
  fileSystem?: CreateSnapshotParams["fileSystem"],
  hostFileSystem?: FileSystemCallbacks,
  { allowNoInputs = false, hostIncludesLayer = false } = {},
): T {
  const configPath = resolve(configFile);

  using api = startCompiler(hostFileSystem);
  using snapshot = api.createSnapshot({ openProjects: [configPath], ensurePrograms: true, fileSystem });
  const project = snapshot.getConfiguredProject(configPath);
  if (!project) {
    throw new Error(`TypeScript could not open the project configuration at ${configPath}`);
  }

  const { program } = project;
  const configDiagnostics = program.getConfigFileParsingDiagnostics();
  // Removing the last matching source in a virtual snapshot can leave an empty program.
  const fatalConfigDiagnostics = fileSystem || allowNoInputs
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

  return analyzeProject(project, snapshot, query);

  function analyzeProject<Result>(
    selected: Project,
    view: typeof snapshot,
    collect: TypeScriptProjectQuery<Result>,
  ): Result {
    const sourceFiles = selected.program.getSourceFileNames().filter(path => {
      const metadata = selected.program.getSourceFileMetadata(path);
      return !metadata?.isDefaultLibrary && !metadata?.isFromExternalLibrary;
    });
    const compilerOptions = selected.program.getCompilerOptions();
    using resources = new DisposableStack();
    let resolver: ModuleResolver | undefined;
    return collect({
      configPath, project: selected, sourceFiles,
      // Experiment hosts already resolve edits through aliases. Reapplying raw paths would reintroduce symlinks.
      files: projectFiles(dirname(configPath), hostFileSystem, hostIncludesLayer ? undefined : fileSystem),
      get reportMetadata() {
        return projectReportMetadata(configPath, selected, sourceFiles, [...configDiagnostics, ...programDiagnostics]);
      },
      resolveModule(specifier, containingDirectory, mode) {
        resolver ??= resources.use(api.createModuleResolver(compilerOptions));
        return resolver.resolveModuleName(specifier, containingDirectory, mode, { snapshot: view }).resolvedModule;
      },
      withAdditionalSources<Output>(files: RequestFileEntries, collectAdditional: TypeScriptProjectQuery<Output>) {
        using augmented = view.update({
          fileSystem: createFileSystemLayer(files),
          createPrograms: [{
            rootFiles: [...selected.parsedCommandLine.fileNames, ...files.map(([path]) => path)],
            compilerOptions,
            options: { projectReferences: selected.parsedCommandLine.projectReferences },
          }],
        });
        return analyzeProject(augmented.operation.createdPrograms[0].getProject(), augmented, collectAdditional);
      },
    });
  }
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
