import { dirname } from "node:path";
import type { Project } from "typescript/sync";
import { relativeSourcePath } from "../graph/source-identity.ts";
import { formatProjectDiagnostics, type ProjectDiagnostic, type ProjectReportMetadata } from "./typescript-project-diagnostics.ts";

interface MapperInspection {
  package: string;
  version?: string;
  status: "active" | "disabled" | "failed";
  mappedSourceCount: number;
  mappedFiles: string[];
  incompleteFiles: string[];
}

// TypeScript merges inherited registrations into raw, separately from compilerOptions.
export function mapperRegistrations(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("contentMappers" in raw) || !Array.isArray(raw.contentMappers)) return [];
  return raw.contentMappers.filter((entry): entry is { package: string } => typeof entry?.package === "string");
}

export function isMapperFailure({ code }: ProjectDiagnostic) {
  return code === "TS18068" || code === "TS18069";
}

// An MDX import can bring a mapped file into the augmented program for the first time.
export function additionalMapperDiagnostics({ program, parsedCommandLine }: Project, directory: string) {
  if (!mapperRegistrations(parsedCommandLine.raw).length) return [];
  const diagnostics = [...program.getProgramDiagnostics(), ...program.getSyntacticDiagnostics()];
  return formatProjectDiagnostics(directory, diagnostics).filter(isMapperFailure);
}

export function inspectMappers(
  { program, parsedCommandLine }: Project, sourceFiles: readonly string[], { configPath, diagnostics }: ProjectReportMetadata,
  enabled: boolean,
): MapperInspection[] {
  const registrations = mapperRegistrations(parsedCommandLine.raw);
  if (!registrations.length) return [];

  const entries = new Map<string, MapperInspection>();
  function entryFor(name: string) {
    const entry: MapperInspection = entries.get(name) ?? {
      package: name, status: enabled ? "active" : "disabled", mappedSourceCount: 0, mappedFiles: [], incompleteFiles: [],
    };
    entries.set(name, entry);
    return entry;
  }
  for (const registration of registrations) entryFor(registration.package);

  // A disabled or failed transformation can still have a mapper identity and an empty virtual source.
  // Conversely, successful, entirely generated content can have no span map.
  const failed = new Set(diagnostics?.filter(d => d.code === "TS18069").map(d => d.file));
  for (const path of sourceFiles) {
    const source = program.getSourceFile(path);
    if (!source?.contentMapper || source.canonicalSourceFileName) continue;
    const identity = source.contentMapper;
    const separator = identity.lastIndexOf("@");
    const name = separator > 0 ? identity.slice(0, separator) : identity;
    // A package registered by a relative path or alias can have a different manifest name.
    const registration = registrations.length === 1 ? registrations[0]
      : registrations.find(r => r.package === name || r.package.endsWith("/" + name));
    const entry = entryFor(registration?.package ?? name);
    if (separator > 0) entry.version = identity.slice(separator + 1);
    const file = relativeSourcePath(dirname(configPath), path);
    if (!enabled || failed.has(file)) {
      entry.incompleteFiles.push(file);
      if (enabled) entry.status = "failed";
    } else {
      entry.mappedFiles.push(file);
      entry.mappedSourceCount++;
    }
  }
  for (const entry of entries.values()) {
    entry.mappedFiles.sort();
    entry.incompleteFiles.sort();
  }
  return [...entries.values()];
}
