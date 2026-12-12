import { parseArgs } from "node:util";
import { analyzeGitDiff } from "../analysis/git/git-diff.ts";
import { requireProject, type ProjectCommand } from "./project-command.ts";

export const diffCommand: ProjectCommand = {
  description: "Compare declarations and their impact across two Git snapshots.",
  extraUsage: " [--base <revision>] [--head <revision|INDEX|WORKTREE> | --patch <path>]",
  run(command, args) {
    const { values } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        base: { type: "string", default: "HEAD" },
        head: { type: "string" },
        patch: { type: "string" },
      },
    });
    const configFile = requireProject(command, values.project);
    if (values.head !== undefined && values.patch !== undefined) throw new Error("Specify either --head or --patch.");
    if (values.base === "" || values.head === "" || values.patch === "") throw new Error("Git comparison options require nonempty values.");
    const comparison = values.patch
      ? { base: values.base, patch: values.patch }
      : { base: values.base, head: values.head ?? "WORKTREE" };
    return { report: analyzeGitDiff(configFile, comparison) };
  },
};
