import { dirname } from "node:path";
import { relativeSourcePath } from "../graph/source-identity.ts";
import { inspectMappers } from "./content-mappers/mapped-sources.ts";
import { sourceMappings } from "./content-mappers/source-mappings.ts";
import type { ProjectInput } from "./project-input.ts";
import { withTypeScriptProject, type TypeScriptProjectContext } from "./typescript-project.ts";
import type { ProjectReportMetadata } from "./typescript-project-diagnostics.ts";

interface ProjectInspection extends ProjectReportMetadata {
  contentMappers?: ReturnType<typeof inspectMappers>;
  configFiles: string[];
  rootFiles: string[];
  sourceFiles: string[];
  projectReferences: string[];
}

export function collectTypeScriptProjectInspection(context: TypeScriptProjectContext): ProjectInspection {
  const { configPath, project, reportMetadata } = context;
  const { program, parsedCommandLine } = project;
  const contentMappers = inspectMappers(context);
  const projectDirectory = dirname(configPath);
  const relativePaths = (paths: readonly string[]) => paths.map(path => relativeSourcePath(projectDirectory, path)).sort();

  return {
    ...reportMetadata,
    ...(contentMappers.length > 0 && { contentMappers }),
    configFiles: relativePaths(program.getConfigFileNames()),
    rootFiles: relativePaths(parsedCommandLine.fileNames),
    sourceFiles: sourceMappings(context).files,
    projectReferences: relativePaths(parsedCommandLine.projectReferences?.map(({ path }) => path) ?? []),
  };
}

export function inspectTypeScriptProject(configFile: ProjectInput): ProjectInspection {
  return withTypeScriptProject(configFile, collectTypeScriptProjectInspection);
}
