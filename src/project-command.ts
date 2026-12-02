import { parseArgs } from "node:util";

interface CommandResult {
  report: unknown;
  exitCode?: number;
}

export interface ProjectCommand {
  description: string;
  extraUsage?: string;
  run: (command: string, args: string[]) => CommandResult;
}

export function requireProject(command: string, configFile: string | undefined): string {
  if (!configFile) throw new Error(`The ${command} command requires --project <tsconfig.json>.`);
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
