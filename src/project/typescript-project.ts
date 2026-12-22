import { dirname } from "node:path";
import { isExpressionStatement, isObjectLiteralExpression, isPropertyAssignment, isStringLiteral } from "typescript/ast/is";
import { createFileSystemLayer, type FileSystemCallbacks, type RequestFileEntries } from "typescript/fs";
import {
  formatDiagnostics, ModuleKind, ModuleResolutionKind, type DocumentIdentifier,
  type CreateSnapshotParams, type RetainedSourceFile, type ModuleResolver, type Project, type ResolvedModule, type ResolutionMode,
} from "typescript/sync";
import { mapperRegistrations } from "./content-mappers/registrations.ts";
import { projectFiles } from "./project-files.ts";
import { projectRequest, type ProjectInput } from "./project-input.ts";
import { startCompiler } from "./typescript-compiler.ts";
import { projectReportMetadata, type ProjectReportMetadata } from "./typescript-project-diagnostics.ts";

export interface TypeScriptProjectContext {
  configPath: string;
  readonly runExternalCode?: boolean;
  project: Project;
  sourceFiles: readonly string[];
  readonly reportMetadata: ProjectReportMetadata;
  readonly files: ReturnType<typeof projectFiles>;
  resolveModule(specifier: string, containingDirectory: string, mode: ResolutionMode): ResolvedModule | undefined;
  createSourceFile(name: string, text: string): RetainedSourceFile;
  resolveMapperIdentity(packageName: string): string | undefined;
  withAdditionalSources<T>(files: RequestFileEntries, query: TypeScriptProjectQuery<T>): T;
}

export type TypeScriptProjectQuery<T> = (context: TypeScriptProjectContext) => T & (
  Extract<T, PromiseLike<unknown>> extends never ? T : never
);

interface ProjectLoadOptions {
  fileSystem?: CreateSnapshotParams["fileSystem"];
  hostFileSystem?: FileSystemCallbacks;
  hostIncludesLayer?: boolean;
  // Graph queries can discover MDX after loading. Comparisons can also lose configured roots.
  inputPolicy?: "strict" | "allow-empty" | "partial";
}

// Re-serialising the JSONC here would move mapper diagnostics to virtual config
// coordinates. Pin the selected roots at the end, preserving every other property.
function configWithRoots({ program }: Project, configPath: string, roots: DocumentIdentifier[]) {
  const source = program.getConfigSourceFile(configPath);
  const statement = source?.statements[0];
  if (!source || !statement || !isExpressionStatement(statement) || !isObjectLiteralExpression(statement.expression)) {
    throw new Error(`Invalid project configuration at ${configPath}`);
  }
  const { properties } = statement.expression;
  const files = '"files":' + JSON.stringify(roots) + "}";
  const last = properties.at(-1);
  let prefix = source.text.slice(0, last?.end ?? statement.expression.getStart(source) + 1);
  for (const [i, property] of properties.entries()) {
    if (!isPropertyAssignment(property) || !isStringLiteral(property.name) || property.name.text !== "files") continue;
    const start = property.getStart(source);
    if (property === last) return prefix.slice(0, start) + files;
    const end = properties[i + 1].getStart(source);
    prefix = prefix.slice(0, start) + prefix.slice(start, end).replace(/[^\r\n]/g, " ") + prefix.slice(end);
  }
  return prefix + (last ? "," : "") + files;
}

/**
 * Return data detached from the compiler snapshot, which is disposed when the query returns.
 * Virtual snapshots can return partial results with diagnostics for missing inputs.
 */
export function withTypeScriptProject<T>(
  configFile: ProjectInput,
  query: TypeScriptProjectQuery<T>,
  { fileSystem, hostFileSystem, hostIncludesLayer = false, inputPolicy = "strict" }: ProjectLoadOptions = {},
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
  const fatalConfigDiagnostics = inputPolicy !== "strict"
    ? configDiagnostics.filter(({ code }) => code !== 18003) // No inputs found.
    : configDiagnostics;
  if (fatalConfigDiagnostics.length > 0) {
    throw new Error(formatDiagnostics(fatalConfigDiagnostics, api).trimEnd());
  }

  const programDiagnostics = program.getProgramDiagnostics();
  if (inputPolicy !== "partial") {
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
    let mapperResolver: ModuleResolver | undefined;
    let metadata: ProjectReportMetadata | undefined;
    // Experiment hosts already resolve edits through aliases. Reapplying raw paths would reintroduce symlinks.
    const inputs = projectFiles(dirname(configPath), hostFileSystem, hostIncludesLayer ? undefined : fileSystem);
    return collect({
      configPath, project: selected, sourceFiles, runExternalCode, files: inputs,
      get reportMetadata() {
        return metadata ??= projectReportMetadata(this, selected === project
          ? [...configDiagnostics, ...programDiagnostics]
          : [...selected.program.getConfigFileParsingDiagnostics(), ...selected.program.getProgramDiagnostics()]);
      },
      resolveModule(specifier, containingDirectory, mode) {
        resolver ??= resources.use(api.createModuleResolver(compilerOptions));
        return resolver.resolveModuleName(specifier, containingDirectory, mode, { snapshot: view }).resolvedModule;
      },
      createSourceFile: (name, text) => api.createSourceFile(name, text),
      resolveMapperIdentity(packageName) {
        // Mapper manifests are package metadata, independent of application import aliases and exports.
        mapperResolver ??= resources.use(api.createModuleResolver({
          moduleResolution: ModuleResolutionKind.Bundler, resolveJsonModule: true, resolvePackageJsonExports: false,
        }));
        const { resolvedModule } = mapperResolver.resolveModuleName(
          packageName + "/package.json", dirname(configPath), ModuleKind.None, { snapshot: view },
        );
        if (!resolvedModule) return;
        const { packageId, resolvedFileName } = resolvedModule;
        if (packageId) return packageId.name + "@" + packageId.version;
        // Relative packages outside node_modules have no compiler package ID.
        const text = inputs.readFile(resolvedFileName);
        if (text === undefined) return;
        const { config } = api.parseConfigFileTextToJson(resolvedFileName, text);
        if (!config || typeof config !== "object" || !("name" in config) || typeof config.name !== "string") return;
        return "version" in config && typeof config.version === "string" ? config.name + "@" + config.version : config.name;
      },
      withAdditionalSources<Output>(files: RequestFileEntries, collectAdditional: TypeScriptProjectQuery<Output>) {
        const rootFiles = [...selected.parsedCommandLine.fileNames, ...files.map(([path]) => path)];
        if (mapperRegistrations(selected.parsedCommandLine.raw).length) {
          // Synthetic programs lose project-level mapper registrations and their extends chain.
          const updated = configWithRoots(selected, configPath, rootFiles);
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
