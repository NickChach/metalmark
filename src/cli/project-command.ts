import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type { UnknownSymbolIdError } from "../graph/dependency-traversal.ts";
import type { ProjectRequest } from "../project/project-input.ts";
import type { ProjectReportMetadata } from "../project/typescript-project-diagnostics.ts";

export const projectOptions = {
  project: { type: "string" },
  "run-external-code": { type: "boolean" },
} as const;

interface CommandResult {
  report: unknown;
  exitCode?: number;
}

export function unknownSymbolResult(error: UnknownSymbolIdError, metadata: ProjectReportMetadata): CommandResult {
  return {
    exitCode: 1,
    report: {
      ...metadata,
      error: { code: "UNKNOWN_SYMBOL_ID", symbolId: error.id, message: error.message },
    },
  };
}

export interface ProjectCommand {
  description: string;
  extraUsage?: string;
  run: (command: string, args: string[]) => CommandResult | Promise<void>;
}

export function requireProject(
  command: string, values: { project?: string; "run-external-code"?: boolean },
): ProjectRequest {
  const configFile = values.project ?? (existsSync("tsconfig.json") ? "tsconfig.json" : undefined);
  if (!configFile) throw new Error(`Run metalmark -${command} in a directory with tsconfig.json or specify -project <tsconfig.json>.`);
  return { configFile, runExternalCode: values["run-external-code"] === true };
}

export function projectCommand(description: string, query: (project: ProjectRequest) => unknown): ProjectCommand {
  return {
    description,
    run(command, args) {
      const { values } = parseArgs({ args, options: projectOptions });
      return { report: query(requireProject(command, values)) };
    },
  };
}
