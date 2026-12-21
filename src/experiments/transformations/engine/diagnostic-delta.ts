import { dirname, resolve } from "node:path";
import { isMapperFailure } from "../../../project/content-mappers/mapper-diagnostics.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../../project/typescript-project-diagnostics.ts";
import { baselineOffset, type EditedFile } from "./source-edits.ts";

export function requireMapperCoverage(diagnostics: readonly ProjectDiagnostic[] = []) {
  const failure = diagnostics.find(isMapperFailure);
  if (failure) throw new Error(`Cannot compare experiments with incomplete mapper coverage. ${failure.message}`);
}

export function locateDiagnostics(
  context: TypeScriptProjectContext,
  files: ReadonlyMap<string, EditedFile>,
  realpath: (path: string) => string,
  modified: boolean,
  additional: readonly ProjectDiagnostic[],
) {
  // MDX imports can reveal additional mapped sources after the project check.
  requireMapperCoverage(additional);
  const directory = dirname(context.configPath);
  const keys = new Set<string>();
  const entries = [...(context.reportMetadata.diagnostics ?? []), ...additional].map(diagnostic => {
    const key = diagnosticKey(diagnostic);
    if (key !== undefined) keys.add(key);
    return { diagnostic, key };
  });
  return { entries, keys };

  function diagnosticKey({ file, line, column, ...details }: ProjectDiagnostic) {
    if (file !== undefined && line !== undefined && column !== undefined) {
      const path = resolve(directory, file);
      const edited = files.get(realpath(path));
      if (edited) {
        const source = context.project.program.getSourceFile(path) ?? context.project.program.getSourceFile(edited.path);
        if (!source) return undefined;
        const position = source.getPositionOfLineAndCharacter(line - 1, column - 1);
        const start = edited.diagnosticStarts.find(start => position === (modified ? start.after : start.before));
        // A replaced token and text shared by both snapshots have separate position keys.
        if (start) return JSON.stringify({ ...details, file, editStart: start.before });
        const offset = baselineOffset(position, edited.ranges, modified);
        return offset === undefined ? undefined : JSON.stringify({ ...details, file, offset });
      }
    }
    return JSON.stringify({ ...details, file, line, column });
  }
}

type LocatedDiagnostics = ReturnType<typeof locateDiagnostics>;

export function compareDiagnostics(baseline: LocatedDiagnostics, modified: LocatedDiagnostics) {
  function unmatched({ entries }: LocatedDiagnostics, other: LocatedDiagnostics) {
    return entries.filter(({ key }) => key === undefined || !other.keys.has(key)).map(({ diagnostic }) => diagnostic);
  }

  return {
    introducedDiagnostics: unmatched(modified, baseline),
    resolvedDiagnostics: unmatched(baseline, modified),
  };
}
