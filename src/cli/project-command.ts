import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

interface CommandResult {
  report: unknown;
  exitCode?: number;
}

export interface ProjectCommand {
  description: string;
  extraUsage?: string;
  run: (command: string, args: string[]) => CommandResult | Promise<void>;
}

export function requireProject(command: string, configFile: string | undefined): string {
  if (configFile === undefined && existsSync("tsconfig.json")) return "tsconfig.json";
  if (!configFile) throw new Error(`Run metalmark -${command} in a directory with tsconfig.json or specify -project <tsconfig.json>.`);
  return configFile;
}

export function projectCommand(description: string, query: (configFile: string) => unknown): ProjectCommand {
  return {
    description,
    run(command, args) {
      const { values } = parseArgs({ args, options: { project: { type: "string" } } });
      return { report: query(requireProject(command, values.project)) };
    },
  };
}
