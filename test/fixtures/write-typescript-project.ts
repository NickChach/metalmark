import { join } from "node:path";
import { writeFixtureFiles } from "./write-fixture-files.ts";

export function writeTypeScriptProject(
  directory: string,
  config: string | Readonly<Record<string, unknown>>,
  files: Readonly<Record<string, string>>,
): string {
  writeFixtureFiles(directory, {
    "tsconfig.json": typeof config === "string" ? config : JSON.stringify(config),
    ...files,
  });
  return join(directory, "tsconfig.json");
}
