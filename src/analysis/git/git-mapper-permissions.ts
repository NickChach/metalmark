import { isDeepStrictEqual } from "node:util";
import { mapperRegistrations } from "../../project/content-mappers/registrations.ts";
import { startCompiler } from "../../project/typescript-compiler.ts";
import type { GitSnapshot } from "./git-snapshot.ts";

// A Git endpoint supplies source text, never permission to execute a new mapper.
// Compare the effective registrations (including inherited options) before enabling either endpoint.
export function mapperPermission(configPath: string, snapshot: GitSnapshot, localPath = configPath) {
  if (snapshot.read(configPath) === undefined) return false;
  using candidate = startCompiler(false, snapshot.host);
  const registrations = mapperRegistrations(candidate.parseConfigFile(configPath).raw);
  if (!registrations.length) return false;
  using local = startCompiler(false);
  const trusted = mapperRegistrations(local.parseConfigFile(localPath).raw);
  if (!isDeepStrictEqual(registrations, trusted)) {
    throw new Error("Cannot run content mappers with Git registrations that differ from the local project.");
  }
  // A relative package could point at a manifest supplied by the patch itself.
  const packageName = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u;
  if (registrations.some(entry => !packageName.test(entry.package)) || snapshot.hasDependencyOverrides()) {
    throw new Error("Git comparisons require content mappers registered by package name and locally installed node_modules.");
  }
  return true;
}

export function gitMapperPermissions(configPath: string, baseline: GitSnapshot, head: GitSnapshot, optedIn: boolean) {
  const permissions = {
    baseline: optedIn && mapperPermission(configPath, baseline),
    head: optedIn && mapperPermission(configPath, head),
  };
  // An endpoint without registrations bypasses the local registration check above.
  if (permissions.baseline !== permissions.head) {
    throw new Error("Cannot compare snapshots with content mappers enabled in only one snapshot.");
  }
  return permissions;
}
