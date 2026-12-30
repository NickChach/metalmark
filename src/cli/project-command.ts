import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type { AnalysisReport, AnalysisProject } from "../application.ts";

export const projectOptions = {
  project: { type: "string" },
  "run-external-code": { type: "boolean" },
} as const;

export interface CommandResult {
  report: AnalysisReport;
  exitCode?: number;
}

export interface ProjectCommand {
  description: string;
  extraUsage?: string;
  run: (command: string, args: string[]) => CommandResult | Promise<void>;
}

export function requireProject(
  command: string, values: { project?: string; "run-external-code"?: boolean },
) {
  const configFile = values.project ?? (existsSync("tsconfig.json") ? "tsconfig.json" : undefined);
  if (!configFile) throw new Error(`Run metalmark -${command} in a directory with tsconfig.json or specify -project <tsconfig.json>.`);
  return { configFile, runExternalCode: values["run-external-code"] === true } satisfies AnalysisProject;
}

export function projectCommand(description: string, query: (project: AnalysisProject) => AnalysisReport): ProjectCommand {
  return {
    description,
    run(command, args): CommandResult {
      const { values } = parseArgs({ args, options: projectOptions });
      return { report: query(requireProject(command, values)) };
    },
  };
}
