import { dirname } from "node:path";
import { ModuleKind } from "typescript/sync";
import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode, relativeSourcePath } from "../../../graph/source-identity.ts";
import type { SourceMappings } from "../../../project/content-mappers/source-mappings.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../../project/typescript-project-diagnostics.ts";
import type { MappedDeclarations } from "../../source-mapping/mapped-declarations.ts";
import type { mappedDependencies } from "../../source-mapping/mapped-relationships.ts";
import type { CompilerSite } from "../../source-mapping/source-locations.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { vueBindings, type VueTarget } from "./vue-bindings.ts";
import { vueDocuments } from "./vue-parser.ts";
import { propDependencies, registeredComponents } from "./vue-scripts.ts";
import { templateDependencies } from "./vue-templates.ts";

function vueRelationships(
  context: TypeScriptProjectContext, sources: SourceMappings, index: TypeScriptDeclarationIndex, declarations: MappedDeclarations,
) {
  const diagnostics: ProjectDiagnostic[] = [];
  const documents = vueDocuments(context, sources, diagnostics);
  if (!documents.length && !diagnostics.length) return;
  const components = new Map(documents.map(({ mapping }) => [mapping.source.path, fileNode(mapping.file).id]));
  const templates = new Map<string, (site: CompilerSite) => boolean>();
  const relationships: DependencyRelationship[] = [];
  const scriptFiles = new Map<string, ReturnType<typeof fileNode>>();
  const unresolvedCalls: (CompilerSite & { reason: "no-local-target" })[] = [];

  for (const document of documents) {
    const { mapping, script, scriptSetup, template } = document;
    const { file, originalLocation } = mapping;
    const owner = fileNode(file).id;
    const bindings = vueBindings(mapping, components, context.project.checker, index, declarations, document.syntax?.offsets);
    const site = (offset: number) => ({ file, ...originalLocation(offset) });
    if (script?.src) {
      const { text: specifier, offset } = script.src;
      const resolved = context.resolveModule(specifier, dirname(mapping.path), ModuleKind.ESNext);
      if (resolved && !resolved.isExternalLibraryImport && context.sourceFiles.includes(resolved.resolvedFileName)) {
        const target = fileNode(relativeSourcePath(sources.directory, resolved.resolvedFileName));
        scriptFiles.set(target.id, target);
        relationships.push({
          from: owner, kind: "IMPORTS", to: target.id,
          evidence: { ...site(offset), import: { specifier, kind: "runtime", resolution: "typescript" } },
        });
      } else {
        diagnostics.push({
          code: "VUE_UNSUPPORTED_SCRIPT", severity: "warning", ...site(offset),
          message: `Metalmark could not resolve external Vue script '${specifier}' to a project source. Dependencies may be missing.`,
        });
      }
    }
    let props: VueTarget | undefined;
    if (scriptSetup) {
      using setup = context.createSourceFile("setup." + scriptSetup.lang, scriptSetup.content);
      props = propDependencies(setup.sourceFile, scriptSetup.offset, bindings, owner, (from, to, position) => {
        relationships.push({ from, kind: "TYPE_DEPENDS_ON", to, evidence: site(position) });
      });
    }
    if (!template) continue;
    const start = originalLocation(template.offset);
    const end = originalLocation(template.offset + template.content.length);
    templates.set(file, ({ line, column }) =>
      (line > start.line || line === start.line && column >= start.column)
      && (line < end.line || line === end.line && column < end.column));
    let registered = new Map<string, string | undefined>();
    if (script) {
      using parsed = context.createSourceFile("script." + script.lang, script.content);
      registered = registeredComponents(parsed.sourceFile, script.offset, bindings);
    }
    templateDependencies(context, document, bindings, registered, props,
      (kind, to, offset) => relationships.push({ from: owner, kind, to, evidence: site(offset) }),
      offset => unresolvedCalls.push({ ...site(offset), reason: "no-local-target" }),
      (code, message, offset) => diagnostics.push({ code, message, severity: "warning", ...site(offset) }));
  }
  return { relationships, diagnostics, scriptFiles, unresolvedCalls, inTemplate: (site: CompilerSite) => templates.get(site.file)?.(site) };
}

export function reconcileVueRelationships(
  context: TypeScriptProjectContext, sources: SourceMappings, index: TypeScriptDeclarationIndex,
  projection: ReturnType<typeof mappedDependencies>,
) {
  const { declarations, moduleNodes, relationships } = projection;
  const vue = vueRelationships(context, sources, index, declarations);
  if (!vue) return { ...projection, diagnostics: undefined };

  const unresolvedCalls = <T extends CompilerSite>(calls: readonly T[]) => {
    const mapped = projection.unresolvedCalls(calls);
    return [...mapped.filter(site => !vue.inTemplate(site)), ...vue.unresolvedCalls];
  };

  // Generic projection drops imports introduced by the mapper, including
  // the rewritten .js import for an authored external TypeScript script.
  if (vue.scriptFiles.size) {
    for (const node of moduleNodes) vue.scriptFiles.delete(node.id);
    moduleNodes.push(...vue.scriptFiles.values());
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
  return { declarations, moduleNodes, relationships: [...retained, ...additions.values()], unresolvedCalls, diagnostics: vue.diagnostics };
}
