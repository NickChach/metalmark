import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mapperRegistrations, startCompiler } from "../../project/compiler.ts";
import type { SnapshotProject } from "./git-snapshot.ts";

// A Git endpoint supplies source text, never permission to execute a new mapper.
// Compare the effective registrations (including inherited options) before enabling either endpoint.
export function mapperPermission(project: SnapshotProject, localPath: string) {
  const { configPath, host, hasConfig } = project;
  if (!hasConfig) return false;
  using candidate = startCompiler(false, host);
  const registrations = mapperRegistrations(candidate.parseConfigFile(configPath).raw);
  if (!registrations.length) return false;
  using local = startCompiler(false);
  // Resolve the local directory independently. A historical link may point to a different project.
  const localConfig = join(realpathSync(dirname(localPath)), basename(localPath));
  const trusted = mapperRegistrations(local.parseConfigFile(localConfig).raw);
  if (!isDeepStrictEqual(registrations, trusted)) {
    throw new Error("Cannot run content mappers with Git registrations that differ from the local project.");
  }
  // A relative package could point at a manifest supplied by the patch itself.
  const packageName = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u;
  if (registrations.some(entry => !packageName.test(entry.package)) || project.hasDependencyOverrides()) {
    throw new Error("Git comparisons require content mappers registered by package name and locally installed node_modules.");
  }
  return true;
}

export function gitMapperPermissions(configPath: string, baseline: SnapshotProject, head: SnapshotProject, optedIn: boolean) {
  const permissions = {
    baseline: optedIn && mapperPermission(baseline, configPath),
    head: optedIn && mapperPermission(head, configPath),
  };
  // An endpoint without registrations bypasses the local registration check above.
  if (permissions.baseline !== permissions.head) {
    throw new Error("Cannot compare snapshots with content mappers enabled in only one snapshot.");
  }
  return permissions;
}
