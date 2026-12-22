import { SpanMapFidelity, type ReadonlyTextRange } from "typescript/ast";
import { relativeSourcePath } from "../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../typescript-project.ts";
import type { ProjectDiagnostic } from "../typescript-project-diagnostics.ts";
import { mapperRegistrations } from "./registrations.ts";
import { sourceMappings, type MappedSource } from "./source-mappings.ts";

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

// A supplemental projection may cover an original statement missing from the
// primary map. Check gaps in their combined original ranges, ignoring anchors.
function missingStatementMapping(projections: MappedSource[]) {
  const original = projections[0].source.originalText;
  const segments = projections.flatMap(({ spans }) => spans?.segments ?? []);
  segments.sort((a, b) => a.originalStart - b.originalStart);
  const gaps: ReadonlyTextRange[] = [];
  let end = 0;
  for (const { originalStart, originalEnd } of segments) {
    if (originalEnd <= originalStart) continue;
    if (originalStart > end) gaps.push({ pos: end, end: originalStart });
    end = Math.max(end, originalEnd);
  }
  if (end < original.length) gaps.push({ pos: end, end: original.length });
  if (!gaps.length) return false;

  for (const { source, spans } of projections) {
    for (const statement of source.statements) {
      const start = statement.getStart(source);
      // A mapped statement can be repeated in an unmapped comment or template.
      if (spans?.virtualToOriginalSpan({ pos: start, end: statement.end }).fidelity === SpanMapFidelity.Exact) continue;
      // Only check statements copied from the original. Synthetic helpers and
      // differences in whitespace or trailing semicolons need no mappings.
      const text = statement.getText(source).replace(/;$/, "");
      if (!text) continue;
      const offset = source.text === original ? start : original.indexOf(text);
      if (offset < 0) continue;
      const limit = offset + text.length;
      for (const gap of gaps) {
        if (gap.pos >= limit) break;
        if (gap.end <= offset) continue;
        if (/[\p{ID_Continue}$]/u.test(original.slice(Math.max(gap.pos, offset), Math.min(gap.end, limit)))) return true;
      }
    }
  }
  return false;
}

export function missingMappingDiagnostics(context: TypeScriptProjectContext) {
  const diagnostics: ProjectDiagnostic[] = [];
  if (!context.runExternalCode) return diagnostics;
  const { mapped } = sourceMappings(context);
  const documents = new Map<string, MappedSource[]>();
  for (const mapping of mapped.values()) {
    const projections = documents.get(mapping.file) ?? [];
    projections.push(mapping);
    documents.set(mapping.file, projections);
  }
  for (const [file, projections] of documents) {
    if (!missingStatementMapping(projections)) continue;
    diagnostics.push({
      code: "MISSING_SOURCE_MAPPING", severity: "warning", file,
      message: "The content mapper copied source statements without mapping them. Dependency analysis is incomplete.",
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
  return (view.reportMetadata.diagnostics ?? []).filter(d => {
    if (reported.has(JSON.stringify(d))) return false;
    // Inherited mapper options can produce project-level errors with no file.
    return isMapperFailure(d) || (d.file ? mapped.has(d.file) || configs.has(d.file) : !/^TS\d+$/.test(d.code));
  });
}
