import { dirname, resolve } from "node:path";
import {
  API, ModuleKind, formatDiagnostics, type CreateSnapshotParams, type ModuleResolver, type Project, type ResolvedModule,
} from "typescript/sync";
import { relativeSourcePath } from "./source-identity.ts";

interface ProjectInspection {
  configPath: string;
  configFiles: string[];
  rootFiles: string[];
  sourceFiles: string[];
  projectReferences: string[];
}

export interface TypeScriptProjectContext {
  configPath: string;
  project: Project;
  sourceFiles: readonly string[];
  resolveRequire(specifier: string, containingDirectory: string): ResolvedModule | undefined;
}

type SynchronousResult<T> = Extract<T, PromiseLike<unknown>> extends never ? T : never;

/** Return data detached from the compiler snapshot, which is disposed when the query returns. */
export function withTypeScriptProject<T>(
  configFile: string,
  query: (context: TypeScriptProjectContext) => T & SynchronousResult<T>,
  fileSystem?: CreateSnapshotParams["fileSystem"],
): T {
  const configPath = resolve(configFile);

  using api = new API({ runExternalCode: false });
  using snapshot = api.createSnapshot({ openProjects: [configPath], ensurePrograms: true, fileSystem });
  const project = snapshot.getConfiguredProject(configPath);
  if (!project) {
    throw new Error(`TypeScript could not open the project configuration at ${configPath}`);
  }

  const { program } = project;
  const configDiagnostics = program.getConfigFileParsingDiagnostics();
  if (configDiagnostics.length > 0) {
    throw new Error(formatDiagnostics(configDiagnostics, api).trimEnd());
  }

  const missingFileDiagnostics = program.getProgramDiagnostics().filter(({ code }) =>
    code === 6053 || code === 6231, // File not found or path could not be resolved.
  );
  if (missingFileDiagnostics.length > 0) {
    throw new Error(formatDiagnostics(missingFileDiagnostics, api).trimEnd());
  }

  const sourceFiles = program.getSourceFileNames().filter(path => {
    const metadata = program.getSourceFileMetadata(path);
    return !metadata?.isDefaultLibrary && !metadata?.isFromExternalLibrary;
  });

  using resources = new DisposableStack();
  let resolver: ModuleResolver | undefined;
  return query({
    configPath, project, sourceFiles,
    resolveRequire(specifier, containingDirectory) {
      // The program may not have cached resolutions for require calls in TypeScript files.
      resolver ??= resources.use(api.createModuleResolver(program.getCompilerOptions()));
      return resolver.resolveModuleName(specifier, containingDirectory, ModuleKind.CommonJS, { snapshot }).resolvedModule;
    },
  });
}

export function inspectTypeScriptProject(configFile: string): ProjectInspection {
  return withTypeScriptProject(configFile, ({ configPath, project, sourceFiles }) => {
    const { program, parsedCommandLine } = project;
    const projectDirectory = dirname(configPath);
    const relativePaths = (paths: readonly string[]) => paths.map(path => relativeSourcePath(projectDirectory, path)).sort();

    return {
      configPath,
      configFiles: relativePaths(program.getConfigFileNames()),
      rootFiles: relativePaths(parsedCommandLine.fileNames),
      sourceFiles: relativePaths(sourceFiles),
      projectReferences: relativePaths(parsedCommandLine.projectReferences?.map(({ path }) => path) ?? []),
    };
  });
}
