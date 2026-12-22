import { relativeSourcePath } from "../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../typescript-project.ts";
import type { ProjectDiagnostic } from "../typescript-project-diagnostics.ts";
import { mapperRegistrations } from "./registrations.ts";
import { sourceMappings } from "./source-mappings.ts";

// TypeScript 7.1 reports process failures at project level and invalid results on the
// original file. A mapper can also report its own generation failure as a syntax error.
const failures = new Set([
  "TS18068", "TS18099", // disabled, failed initialisation
  "TS18069", "TS18073", // failed transform, invalid verbatim segment
  "TS18081", "TS18082", "TS18083", // overlapping mappings, invalid features or mapping kind
  "vue6", "vue7", // @vue/content-mapper generation failure, incompatible compiler
  "MISSING_SOURCE_MAPPING",
]);

export function isMapperFailure({ code }: ProjectDiagnostic) {
  return failures.has(code);
}

export function missingMappingDiagnostics(context: TypeScriptProjectContext) {
  const diagnostics: ProjectDiagnostic[] = [];
  if (!context.runExternalCode) return diagnostics;
  const { mapped } = sourceMappings(context);
  const covered = new Set<string>();
  for (const { file, spans } of mapped.values()) {
    if (spans?.segments.some(s => s.originalEnd > s.originalStart)) covered.add(file);
  }
  for (const { file, source } of mapped.values()) {
    if (covered.has(file) || !source.text) continue;
    // Entirely synthetic output can legitimately have no map. Only flag evidence
    // of copied application code, considering all projections of the same input.
    const original = source.originalText.trim();
    if (!original || !source.statements.some(statement => {
      const text = statement.getText(source);
      return text && original.includes(text);
    })) continue;
    covered.add(file);
    diagnostics.push({
      code: "MISSING_SOURCE_MAPPING", severity: "warning", file,
      message: "The content mapper returned code matching the source without source mappings. Dependency analysis is incomplete.",
    });
  }
  return diagnostics;
}

// An MDX import can bring a mapped file into the augmented program for the first time.
// Retain distinct sites and messages while excluding diagnostics on the synthetic MDX roots.
export function additionalMapperDiagnostics(context: TypeScriptProjectContext, view: TypeScriptProjectContext) {
  if (!mapperRegistrations(view.project.parsedCommandLine.raw).length) return [];
  const { directory, mapped } = sourceMappings(view);
  // The compiler first validates mapper options when the first matching file loads.
  const configs = new Set(view.project.program.getConfigFileNames().map(path => relativeSourcePath(directory, path)));
  const reported = new Set(context.reportMetadata.diagnostics?.map(d => JSON.stringify(d)));
  return (view.reportMetadata.diagnostics ?? []).filter(d =>
    (isMapperFailure(d) || d.file && (mapped.has(d.file) || configs.has(d.file))) && !reported.has(JSON.stringify(d)));
}
