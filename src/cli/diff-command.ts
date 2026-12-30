import { parseArgs } from "node:util";
import { compareChanges, type ChangeComparison } from "../application.ts";
import { projectOptions, requireProject, type CommandResult, type ProjectCommand } from "./project-command.ts";

export const comparisonUsage = "[--base <revision>] [--head <revision|INDEX|WORKTREE> | --patch <path>]";
export const comparisonOptions = {
  ...projectOptions,
  base: { type: "string" },
  head: { type: "string" },
  patch: { type: "string" },
} as const;

export function gitComparison({ base = "HEAD", head, patch }: { base?: string; head?: string; patch?: string }): ChangeComparison {
  if (head !== undefined && patch !== undefined) throw new Error("Specify either --head or --patch.");
  if (!base || head === "" || patch === "") throw new Error("Git comparison options require nonempty values.");
  return patch ? { base, patch } : { base, head: head ?? "WORKTREE" };
}

export const diffCommand: ProjectCommand = {
  description: "Compare declarations and their impact across two Git snapshots.",
  extraUsage: " " + comparisonUsage,
  run(command, args): CommandResult {
    const { values } = parseArgs({ args, options: comparisonOptions });
    return { report: compareChanges(requireProject(command, values), gitComparison(values)) };
  },
};
