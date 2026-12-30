import { parseArgs } from "node:util";
import { graphReport, snapshotReport } from "../reporting.ts";
import { gitGraph } from "../analysis/git/git-graph.ts";
import { buildTypeScriptGraph } from "../analysis/graph/typescript-graph.ts";
import { unresolvedHelp } from "./unresolved-help.ts";
import { projectOptions, requireProject, type ProjectCommand } from "./project-command.ts";

export const graphCommand: ProjectCommand = {
  description: "Read the project on disk without Git, or select a Git tree and include snapshot metadata."
    + "\n  Historical results use locally installed dependencies. Expanded reports cost more time and memory."
    + "\n  INDEX reads staged files. WORKTREE includes non-ignored untracked files. Patches default to HEAD."
    + "\n" + unresolvedHelp
    + "\n  Example: metalmark -graph -revision HEAD~1 -include-unresolved",
  extraUsage: " [--include-unresolved] [--revision <revision|INDEX|WORKTREE> | [--base <revision>] --patch <path>]",
  run(command, args) {
    const { values } = parseArgs({ args, options: {
      ...projectOptions, "include-unresolved": { type: "boolean" },
      revision: { type: "string" }, base: { type: "string" }, patch: { type: "string" },
    } });
    const { revision, base, patch, "include-unresolved": include } = values;
    if (revision === "" || base === "" || patch === "") throw new Error("Snapshot options require nonempty values.");
    if (base && !patch) throw new Error("--base requires --patch.");
    if (revision && patch) throw new Error("Specify either --revision or --patch.");
    if (!revision && !patch) {
      const graph = buildTypeScriptGraph(requireProject(command, values), { includeUnresolved: include, includeDiagnostics: true });
      return { report: graphReport(graph) };
    }
    // A historical configuration can be absent on disk.
    const project = requireProject(command, { ...values, project: values.project ?? "tsconfig.json" });
    const graph = gitGraph(project, patch ? { base: base ?? "HEAD", patch } : { revision: revision! }, include);
    return { report: snapshotReport(graph) };
  },
};
