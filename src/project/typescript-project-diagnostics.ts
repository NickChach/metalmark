import { dirname } from "node:path";
import { DiagnosticCategory, type Diagnostic, type Project } from "typescript/sync";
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

export function projectReportMetadata(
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
      const { declaration, composite } = program.getCompilerOptions();
      if (declaration ?? composite) {
        for (const diagnostic of program.getDeclarationDiagnostics(sourceFiles)) compilerDiagnostics.push(diagnostic);
      }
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
