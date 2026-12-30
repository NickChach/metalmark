import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ProjectRequest } from "../../project.ts";
import { withTypeScriptProject } from "../../project/compiler.ts";
import { collectTypeScriptGraph, withGraphMetadata } from "../../analysis.ts";
import { mapperPermission } from "./git-mapper-permissions.ts";
import { openGitProject } from "./git-repository.ts";
import { gitSnapshots } from "./git-snapshot.ts";

type Selection = { revision: string } | { base: string; patch: string };

export function gitGraph(request: ProjectRequest, selection: Selection, includeUnresolved = false) {
  const { root, configPath: requestedPath } = openGitProject(request.configFile);
  const snapshots = gitSnapshots(root);
  using resources = new DisposableStack();
  function select(input: Selection) {
    if ("revision" in input) return snapshots.select(input.revision);
    const { base, patch } = input;
    const scratch = resources.use(mkdtempDisposableSync(join(tmpdir(), "metalmark-graph-")));
    const baseTree = snapshots.tree(base);
    return { snapshot: snapshots.patch(baseTree, patch, scratch.path), base, baseTree, patch };
  }
  const { snapshot, ...metadata } = select(selection);
  const configPath = snapshot.resolveProject(requestedPath);
  if (snapshot.read(configPath) === undefined) {
    throw new Error(`The selected snapshot does not contain the project configuration at ${configPath}.`);
  }
  const runExternalCode = request.runExternalCode && mapperPermission(configPath, snapshot, requestedPath);
  return withTypeScriptProject({ configFile: configPath, runExternalCode }, context => ({
    ...withGraphMetadata(context, collectTypeScriptGraph(context, { includeUnresolved }), true),
    snapshot: { repository: basename(root), ...metadata },
  }), { hostFileSystem: snapshot.host, inputPolicy: "allow-empty" });
}
