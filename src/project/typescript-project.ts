import { dirname, resolve } from "node:path";
import type { FileSystemCallbacks } from "typescript/fs";
import {
  API, DiagnosticCategory, ModuleKind, formatDiagnostics,
  type CreateSnapshotParams, type Diagnostic, type ModuleResolver, type Project, type ResolvedModule,
} from "typescript/sync";
import { relativeSourcePath } from "../graph/source-identity.ts";

interface ProjectDiagnostic {
  code: string;
  severity: "error" | "warning";
  message: string;
  file?: string;
  line?: number;
  column?: number;
  projectReferences?: string[];
}

export interface ProjectReportMetadata {
  configPath: string;
  diagnostics?: ProjectDiagnostic[];
}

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

type SynchronousResult<T> = Extract<T, PromiseLike<unknown>> extends never ? T : never;

function projectReportMetadata(
  configPath: string,
  { program, parsedCommandLine }: Project,
  sourceFiles: readonly string[],
  initialDiagnostics: readonly Diagnostic[],
): ProjectReportMetadata {
  const directory = dirname(configPath);
  const references = parsedCommandLine.projectReferences ?? [];
  const solutionOnly = sourceFiles.length === 0 && references.length > 0 && parsedCommandLine.fileNames.length === 0;

  const diagnostics: ProjectDiagnostic[] = [];
  const compilerDiagnostics = [...initialDiagnostics];
  if (solutionOnly) {
    diagnostics.push({
      code: "SOLUTION_CONFIG",
      severity: "warning",
      message: "This config only lists project references. Select a referenced project's tsconfig with --project to analyze its sources.",
      projectReferences: references.map(({ path }) => relativeSourcePath(directory, path)).sort(),
    });
  } else {
    compilerDiagnostics.push(...program.getGlobalDiagnostics());
    if (sourceFiles.length) {
      for (const diagnostic of program.getSyntacticDiagnostics(sourceFiles)) compilerDiagnostics.push(diagnostic);
      for (const diagnostic of program.getSemanticDiagnostics(sourceFiles)) compilerDiagnostics.push(diagnostic);
    }
  }
  const seenDiagnostics = new Set<string>();
  for (const { category, code, text, fileName, startPosition } of compilerDiagnostics) {
    if (category !== DiagnosticCategory.Error && category !== DiagnosticCategory.Warning) continue;
    const diagnostic: ProjectDiagnostic = {
      code: `TS${code}`,
      severity: category === DiagnosticCategory.Error ? "error" : "warning",
      message: text,
      ...(fileName && { file: relativeSourcePath(directory, fileName) }),
      ...(startPosition && { line: startPosition.line + 1, column: startPosition.character + 1 }),
    };
    const key = JSON.stringify(diagnostic);
    if (seenDiagnostics.has(key)) continue;
    seenDiagnostics.add(key);
    diagnostics.push(diagnostic);
  }
  return diagnostics.length ? { configPath, diagnostics } : { configPath };
}

/**
 * Return data detached from the compiler snapshot, which is disposed when the query returns.
 * Virtual snapshots can return partial results with diagnostics for missing inputs.
 */
export function withTypeScriptProject<T>(
  configFile: string,
  query: (context: TypeScriptProjectContext) => T & SynchronousResult<T>,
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
