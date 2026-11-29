import { buildDependencyGraph, type DependencyRelationship } from "./dependency-graph.ts";
import { collectTypeScriptCalls } from "./typescript-calls.ts";
import { withTypeScriptProject } from "./typescript-project.ts";
import { collectTypeScriptSymbols } from "./typescript-symbols.ts";

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, context => {
    const symbols = collectTypeScriptSymbols(context);
    const relationships = collectTypeScriptCalls(context).map(
      ({ callerId, calleeId, file, line, column }): DependencyRelationship => ({
        from: callerId,
        kind: "CALLS",
        to: calleeId,
        evidence: { file, line, column },
      }),
    );

    return { configPath: context.configPath, ...buildDependencyGraph(symbols, relationships) };
  });
}
