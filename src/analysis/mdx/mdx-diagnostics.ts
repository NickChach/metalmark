import { DiagnosticCategory, type Program } from "typescript/sync";
import type { ProjectDiagnostic } from "../../project/typescript-project-diagnostics.ts";
import type { MdxProjection } from "./mdx-documents.ts";

export function collectMdxSemanticDiagnostics(program: Program, projections: readonly MdxProjection[]) {
  const diagnostics: ProjectDiagnostic[] = [];
  for (const { projectedPath, originalLocation, file } of projections) {
    for (const { category, code, text, startPosition } of program.getSemanticDiagnostics(projectedPath)) {
      if (category !== DiagnosticCategory.Error && category !== DiagnosticCategory.Warning) continue;
      // The projection can be analyzed even when the project has no JSX emit configuration.
      if (!startPosition || code === 17004) continue;
      const location = originalLocation(startPosition.line + 1, startPosition.character + 1);
      if (!location) continue;
      diagnostics.push({
        code: `TS${code}`, severity: category === DiagnosticCategory.Error ? "error" : "warning",
        message: text, file, ...location,
      });
    }
  }
  return diagnostics;
}
