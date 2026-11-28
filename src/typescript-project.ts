import { dirname, relative, resolve, sep } from "node:path";
import { API, formatDiagnostics, type Project } from "typescript/sync";

interface ProjectInspection {
  configPath: string;
  configFiles: string[];
  rootFiles: string[];
  sourceFiles: string[];
  projectReferences: string[];
}

interface TypeScriptProjectContext {
  configPath: string;
  project: Project;
  sourceFiles: string[];
  relativePath: (path: string) => string;
}

export function withTypeScriptProject<T>(
  configFile: string,
  query: (context: TypeScriptProjectContext) => T,
): T {
  const configPath = resolve(configFile);
  const projectDirectory = dirname(configPath);
  const relativePath = (path: string) => relative(projectDirectory, path).split(sep).join("/") || ".";

  using api = new API({ runExternalCode: false });
  using snapshot = api.createSnapshot({ openProjects: [configPath], ensurePrograms: true });
  const project = snapshot.getConfiguredProject(configPath);
  if (!project) {
    throw new Error(`TypeScript could not open the project configuration at ${configPath}`);
  }

  const { program } = project;
  const configDiagnostics = program.getConfigFileParsingDiagnostics();
  if (configDiagnostics.length > 0) {
    throw new Error(formatDiagnostics(configDiagnostics, api).trimEnd());
  }

  const sourceFiles = program.getSourceFileNames().filter(path => {
    const metadata = program.getSourceFileMetadata(path);
    return !metadata?.isDefaultLibrary && !metadata?.isFromExternalLibrary;
  });

  return query({ configPath, project, sourceFiles, relativePath });
}

export function inspectTypeScriptProject(configFile: string): ProjectInspection {
  return withTypeScriptProject(configFile, ({ configPath, project, sourceFiles, relativePath }) => {
    const { program, parsedCommandLine } = project;
    const relativePaths = (paths: readonly string[]) => paths.map(relativePath).sort();

    return {
      configPath,
      configFiles: relativePaths(program.getConfigFileNames()),
      rootFiles: relativePaths(parsedCommandLine.fileNames),
      sourceFiles: relativePaths(sourceFiles),
      projectReferences: relativePaths(parsedCommandLine.projectReferences?.map(({ path }) => path) ?? []),
    };
  });
}
