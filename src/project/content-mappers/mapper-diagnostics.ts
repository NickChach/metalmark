import type { Project } from "typescript/sync";
import { formatProjectDiagnostics, type ProjectDiagnostic } from "../typescript-project-diagnostics.ts";
import { mapperRegistrations } from "./registrations.ts";

export function isMapperFailure({ code }: ProjectDiagnostic) {
  return code === "TS18068" || code === "TS18069";
}

// An MDX import can bring a mapped file into the augmented program for the first time.
export function additionalMapperDiagnostics({ program, parsedCommandLine }: Project, directory: string) {
  if (!mapperRegistrations(parsedCommandLine.raw).length) return [];
  const diagnostics = [...program.getProgramDiagnostics(), ...program.getSyntacticDiagnostics()];
  return formatProjectDiagnostics(directory, diagnostics).filter(isMapperFailure);
}
