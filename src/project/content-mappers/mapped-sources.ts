import { dirname } from "node:path";
import { relativeSourcePath } from "../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../typescript-project.ts";
import { mapperRegistrations } from "./registrations.ts";

interface MapperInspection {
  package: string;
  version?: string;
  status: "active" | "disabled" | "failed";
  mappedSourceCount: number;
  mappedFiles: string[];
  incompleteFiles: string[];
}

export function inspectMappers({
  project: { program, parsedCommandLine }, sourceFiles, reportMetadata: { configPath, diagnostics },
  runExternalCode: enabled, resolveMapperIdentity,
}: TypeScriptProjectContext): MapperInspection[] {
  const registrations = mapperRegistrations(parsedCommandLine.raw);
  if (!registrations.length) return [];

  const entries = new Map<string, MapperInspection>();
  const identities = new Map<string, MapperInspection | null>();
  for (const { package: name } of registrations) {
    if (entries.has(name)) continue;
    const entry: MapperInspection = {
      package: name, status: enabled ? "active" : "disabled", mappedSourceCount: 0, mappedFiles: [], incompleteFiles: [],
    };
    entries.set(name, entry);
    // TypeScript reports the manifest name and version even when the registration uses an alias.
    if (registrations.length > 1) {
      const identity = resolveMapperIdentity(name);
      if (identity) identities.set(identity, identities.has(identity) ? null : entry);
    }
  }

  // A disabled or failed transformation can still have a mapper identity and an empty virtual source.
  // Conversely, successful, entirely generated content can have no span map.
  const failed = new Set(diagnostics?.filter(d => d.code === "TS18069").map(d => d.file));
  for (const path of sourceFiles) {
    const source = program.getSourceFile(path);
    if (!source?.contentMapper || source.canonicalSourceFileName) continue;
    const identity = source.contentMapper;
    const separator = identity.lastIndexOf("@");
    const name = separator > 0 ? identity.slice(0, separator) : identity;
    // A null match means two registrations share this identity. Falling back to either name would misattribute files.
    const match = identities.get(identity);
    const entry = match === undefined ? entries.get(entries.size === 1 ? registrations[0].package : name) : match;
    if (!entry) throw new Error(`Cannot uniquely match content mapper '${identity}' to a registered package.`);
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
