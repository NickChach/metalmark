import { dirname } from "node:path";
import { createFileSystemLayer, type FileSystemCallbacks, type RequestFileEntries } from "typescript/fs";
import {
  API, formatDiagnostics,
  type CreateSnapshotParams, type ModuleResolver, type Project, type ResolvedModule, type ResolutionMode,
} from "typescript/sync";
import { relativeSourcePath } from "../graph/source-identity.ts";
import { inspectMappers } from "./content-mappers/mapped-sources.ts";
import { mapperRegistrations } from "./content-mappers/registrations.ts";
import { projectFiles } from "./project-files.ts";
import { projectRequest, type ProjectInput } from "./project-input.ts";
import { projectReportMetadata, type ProjectReportMetadata } from "./typescript-project-diagnostics.ts";

interface ProjectInspection extends ProjectReportMetadata {
  contentMappers?: ReturnType<typeof inspectMappers>;
  configFiles: string[];
  rootFiles: string[];
  sourceFiles: string[];
  projectReferences: string[];
}

export interface TypeScriptProjectContext {
  configPath: string;
  readonly runExternalCode?: boolean;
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

function startCompiler(runExternalCode: boolean, fs?: FileSystemCallbacks) {
  try {
    return new API({ runExternalCode, fs });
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
  configFile: ProjectInput,
  query: TypeScriptProjectQuery<T>,
  fileSystem?: CreateSnapshotParams["fileSystem"],
  hostFileSystem?: FileSystemCallbacks,
  { allowNoInputs = false, hostIncludesLayer = false } = {},
): T {
  const { configFile: configPath, runExternalCode } = projectRequest(configFile);

  using api = startCompiler(runExternalCode, hostFileSystem);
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
    let metadata: ProjectReportMetadata | undefined;
    // Experiment hosts already resolve edits through aliases. Reapplying raw paths would reintroduce symlinks.
    const inputs = projectFiles(dirname(configPath), hostFileSystem, hostIncludesLayer ? undefined : fileSystem);
    return collect({
      configPath, project: selected, sourceFiles, runExternalCode, files: inputs,
      get reportMetadata() {
        return metadata ??= projectReportMetadata(configPath, selected, sourceFiles, selected === project
          ? [...configDiagnostics, ...programDiagnostics]
          : [...selected.program.getConfigFileParsingDiagnostics(), ...selected.program.getProgramDiagnostics()]);
      },
      resolveModule(specifier, containingDirectory, mode) {
        resolver ??= resources.use(api.createModuleResolver(compilerOptions));
        return resolver.resolveModuleName(specifier, containingDirectory, mode, { snapshot: view }).resolvedModule;
      },
      withAdditionalSources<Output>(files: RequestFileEntries, collectAdditional: TypeScriptProjectQuery<Output>) {
        const rootFiles = [...selected.parsedCommandLine.fileNames, ...files.map(([path]) => path)];
        if (mapperRegistrations(selected.parsedCommandLine.raw).length) {
          // Synthetic programs lose project-level mapper registrations. Keep the original JSONC
          // config and its extends chain, pinning the already selected roots alongside MDX.
          const text = inputs.readFile(configPath);
          if (text === undefined) throw new Error(`Cannot read project configuration at ${configPath}`);
          const { config, error } = api.parseConfigFileTextToJson(configPath, text);
          if (error || !config || typeof config !== "object") throw new Error(`Invalid project configuration at ${configPath}`);
          const updated = JSON.stringify({ ...config, files: rootFiles });
          using augmented = view.update({
            fileSystem: createFileSystemLayer([...files, [configPath, updated]]),
            fileNotifications: { changed: [configPath], created: files.map(([path]) => path) },
            ensurePrograms: true,
          });
          const configured = augmented.getConfiguredProject(configPath);
          if (!configured) throw new Error(`TypeScript could not update the project at ${configPath}`);
          const errors = configured.program.getConfigFileParsingDiagnostics();
          if (errors.length) throw new Error(formatDiagnostics(errors, api).trimEnd());
          const missing = files.find(([path]) => !configured.program.getSourceFile(path));
          if (missing) throw new Error(`TypeScript could not load the additional source at ${missing[0]}`);
          return analyzeProject(configured, augmented, collectAdditional);
        }
        using augmented = view.update({
          fileSystem: createFileSystemLayer(files),
          createPrograms: [{
            rootFiles,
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
  configPath, project, sourceFiles, reportMetadata, runExternalCode = false,
}: TypeScriptProjectContext): ProjectInspection {
  const { program, parsedCommandLine } = project;
  const contentMappers = inspectMappers(project, sourceFiles, reportMetadata, runExternalCode);
  const projectDirectory = dirname(configPath);
  const relativePaths = (paths: readonly string[]) => paths.map(path => relativeSourcePath(projectDirectory, path)).sort();

  return {
    ...reportMetadata,
    ...(contentMappers.length > 0 && { contentMappers }),
    configFiles: relativePaths(program.getConfigFileNames()),
    rootFiles: relativePaths(parsedCommandLine.fileNames),
    sourceFiles: relativePaths(sourceFiles),
    projectReferences: relativePaths(parsedCommandLine.projectReferences?.map(({ path }) => path) ?? []),
  };
}

export function inspectTypeScriptProject(configFile: ProjectInput): ProjectInspection {
  return withTypeScriptProject(configFile, collectTypeScriptProjectInspection);
}
