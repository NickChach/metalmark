import type { DependencyRelationship } from "../../graph.ts";
import type { SourceMappings, TypeScriptProjectContext } from "../../project/compiler.ts";
import type { mappedDependencies } from "../source-mapping/mapped-relationships.ts";
import type { CompilerSite } from "../source-mapping/source-locations.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
import { vueRelationships } from "./vue/vue-relationships.ts";

/** Reconcile authored template sites only after generic projection has restored source coordinates. */
export function reconcileVueRelationships(
  context: TypeScriptProjectContext, sources: SourceMappings, index: TypeScriptDeclarationIndex,
  projection: ReturnType<typeof mappedDependencies>,
) {
  const { declarations, moduleNodes, relationships } = projection;
  const vue = vueRelationships(context, sources, index, declarations);
  if (!vue) return { ...projection, diagnostics: undefined, unresolvedImports: [] };

  const unresolvedCalls = <T extends CompilerSite>(calls: readonly T[]) => {
    const mapped = projection.unresolvedCalls(calls);
    return [...mapped.filter(site => !vue.inTemplate(site)), ...vue.unresolvedCalls];
  };

  // Generic projection drops imports introduced by the mapper, including
  // the rewritten .js import for an authored external TypeScript script.
  if (vue.importTargets.size) {
    for (const node of moduleNodes) vue.importTargets.delete(node.id);
    moduleNodes.push(...vue.importTargets.values());
  }
  // Template syntax supersedes the generated type-checking expressions. An
  // explicit script type may also have been recovered by the generic collector.
  const key = ({ from, kind, to, evidence: { file, line, column } }: DependencyRelationship) =>
    JSON.stringify([from, kind, to, file, line, column]);
  const additions = new Map(vue.relationships.map(edge => [key(edge), edge]));
  const retained = relationships.filter(edge => {
    if (vue.inTemplate(edge.evidence)) return false;
    if (edge.kind === "TYPE_DEPENDS_ON" && sources.mapped.has(edge.evidence.file)) additions.delete(key(edge));
    return true;
  });
  const implementations: typeof projection.implementations = calls =>
    projection.implementations(calls).filter(site => !vue.inTemplate(site));
  return { declarations, moduleNodes, implementations, relationships: [...retained, ...additions.values()], unresolvedCalls, unresolvedImports: vue.unresolvedImports, diagnostics: vue.diagnostics };
}
