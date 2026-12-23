import type { TypeScriptProjectContext } from "../typescript-project.ts";
import { isMapperFailure } from "./mapper-diagnostics.ts";
import { mapperRegistrations } from "./registrations.ts";
import { sourceMappings } from "./source-mappings.ts";

interface MapperInspection {
  package: string;
  version?: string;
  status: "active" | "disabled" | "failed";
  mappedSourceCount: number;
  mappedFiles: string[];
  incompleteFiles: string[];
}

function mapperIdentity(identity: string) {
  const separator = identity.lastIndexOf("@");
  return separator > 0
    ? { name: identity.slice(0, separator), version: identity.slice(separator + 1) }
    : { name: identity };
}

export function inspectMappers(context: TypeScriptProjectContext): MapperInspection[] {
  const { project, reportMetadata: { diagnostics }, runExternalCode: enabled, resolveMapperIdentity } = context;
  const registrations = mapperRegistrations(project.parsedCommandLine.raw);
  if (!registrations.length) return [];

  const entries = new Map<string, MapperInspection>();
  const identities = new Map<string, MapperInspection | null>();
  const manifestNames = new Map<MapperInspection, string>();
  for (const { package: name } of registrations) {
    if (entries.has(name)) continue;
    const entry: MapperInspection = {
      package: name, status: enabled ? "active" : "disabled", mappedSourceCount: 0, mappedFiles: [], incompleteFiles: [],
    };
    entries.set(name, entry);
    // TypeScript reports the manifest name and version even when the registration uses an alias.
    const identity = resolveMapperIdentity(name);
    const manifest = identity ? mapperIdentity(identity) : { name };
    manifestNames.set(entry, manifest.name);
    if (manifest.version) entry.version = manifest.version;
    if (identity) identities.set(identity, identities.has(identity) ? null : entry);
  }

  // A disabled or failed transformation can still have a mapper identity and an empty virtual source.
  // Conversely, successful, entirely generated content can have no span map.
  const failures = diagnostics?.filter(isMapperFailure) ?? [];
  const failed = new Set(failures.map(d => d.file));
  // TS18099 quotes the manifest name without a version or file. An alias can
  // share that name with another installed version, even if one is registered directly.
  const unavailable = new Set<string>();
  for (const { code, message } of failures) {
    if (code !== "TS18099") continue;
    const matches = [...manifestNames].filter(([, name]) => message.includes(`'${name}'`));
    if (matches.length !== 1) {
      throw new Error(`Cannot uniquely attribute mapper startup failure (TS18099): ${message}`);
    }
    const [entry] = matches[0];
    entry.status = "failed";
    unavailable.add(entry.package);
  }
  for (const { source, file } of sourceMappings(context).mapped.values()) {
    if (!source.contentMapper || source.canonicalSourceFileName) continue;
    const identity = source.contentMapper;
    const { name, version } = mapperIdentity(identity);
    // A null match means two registrations share this identity. Falling back to either name would misattribute files.
    const match = identities.get(identity);
    const entry = match === undefined ? entries.get(entries.size === 1 ? registrations[0].package : name) : match;
    if (!entry) throw new Error(`Cannot uniquely match content mapper '${identity}' to a registered package.`);
    if (version) entry.version = version;
    if (!enabled || unavailable.has(entry.package) || failed.has(file)) {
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
