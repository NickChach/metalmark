import { dirname } from "node:path";
import { DiagnosticCategory, type Diagnostic } from "typescript/sync";
import { relativeSourcePath } from "../graph/source-identity.ts";
import { missingMappingDiagnostics } from "./content-mappers/mapper-diagnostics.ts";
import type { TypeScriptProjectContext } from "./typescript-project.ts";

export interface ProjectDiagnostic {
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

export function projectReportMetadata(
  context: TypeScriptProjectContext,
  initialDiagnostics: readonly Diagnostic[],
): ProjectReportMetadata {
  const { configPath, sourceFiles, project: { program, parsedCommandLine } } = context;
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
    for (const diagnostic of program.getGlobalDiagnostics()) compilerDiagnostics.push(diagnostic);
    for (const diagnostic of program.getSyntacticDiagnostics()) compilerDiagnostics.push(diagnostic);
    for (const diagnostic of program.getSemanticDiagnostics()) compilerDiagnostics.push(diagnostic);
    const { declaration, composite } = program.getCompilerOptions();
    if (declaration ?? composite) {
      for (const diagnostic of program.getDeclarationDiagnostics()) compilerDiagnostics.push(diagnostic);
    }
  }
  diagnostics.push(...formatProjectDiagnostics(directory, compilerDiagnostics));
  diagnostics.push(...missingMappingDiagnostics(context));
  return diagnostics.length ? { configPath, diagnostics } : { configPath };
}

export function formatProjectDiagnostics(directory: string, compilerDiagnostics: readonly Diagnostic[]) {
  const diagnostics: ProjectDiagnostic[] = [];
  const seenDiagnostics = new Set<string>();
  for (const { category, code, text, fileName, startPosition, source } of compilerDiagnostics) {
    if (category !== DiagnosticCategory.Error && category !== DiagnosticCategory.Warning) continue;
    // Both TypeScript and the mapper supply original positions here. Only convert the index base.
    const diagnostic: ProjectDiagnostic = {
      code: `${source || "TS"}${code}`,
      severity: category === DiagnosticCategory.Error ? "error" : "warning",
      message: code === 18068 && !source
        ? "Content mappers are disabled. Analysis is incomplete. Use -run-external-code only if you trust the project and its mappers."
        : text,
      ...(fileName && { file: relativeSourcePath(directory, fileName) }),
      ...(startPosition && { line: startPosition.line + 1, column: startPosition.character + 1 }),
    };
    const key = JSON.stringify(diagnostic);
    if (seenDiagnostics.has(key)) continue;
    seenDiagnostics.add(key);
    diagnostics.push(diagnostic);
  }
  return diagnostics;
}
