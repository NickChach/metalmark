import { buildDependencyGraph, type DependencyRelationship } from "./dependency-graph.ts";
import { collectTypeScriptCalls } from "./typescript-calls.ts";
import { withTypeScriptProject } from "./typescript-project.ts";
import { collectTypeScriptSymbols } from "./typescript-symbols.ts";
import { collectTypeScriptTypeDependencies } from "./typescript-type-dependencies.ts";

export function buildTypeScriptGraph(configFile: string) {
  return withTypeScriptProject(configFile, context => {
    const symbols = collectTypeScriptSymbols(context);
    const calls = collectTypeScriptCalls(context).map(
      ({ callerId, calleeId, file, line, column }): DependencyRelationship => ({
        from: callerId,
        kind: "CALLS",
        to: calleeId,
        evidence: { file, line, column },
      }),
    );

    const typeDependencies = collectTypeScriptTypeDependencies(context);
    return { configPath: context.configPath, ...buildDependencyGraph(symbols, [...calls, ...typeDependencies]) };
  });
}
