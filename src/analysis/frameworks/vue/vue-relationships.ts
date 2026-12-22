import type { DependencyRelationship } from "../../../graph/dependency-graph.ts";
import { fileNode } from "../../../graph/source-identity.ts";
import type { SourceMappings } from "../../../project/content-mappers/source-mappings.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../../project/typescript-project-diagnostics.ts";
import type { MappedDeclarations } from "../../source-mapping/mapped-declarations.ts";
import type { CompilerSite } from "../../source-mapping/source-locations.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { vueBindings, type VueTarget } from "./vue-bindings.ts";
import { vueDocuments } from "./vue-parser.ts";
import { propDependencies, registeredComponents } from "./vue-scripts.ts";
import { templateDependencies } from "./vue-templates.ts";

export function vueRelationships(
  context: TypeScriptProjectContext, sources: SourceMappings, index: TypeScriptDeclarationIndex, declarations: MappedDeclarations,
) {
  const diagnostics: ProjectDiagnostic[] = [];
  const documents = vueDocuments(context, sources, diagnostics);
  if (!documents.length && !diagnostics.length) return;
  const components = new Map(documents.map(({ mapping }) => [mapping.source.path, fileNode(mapping.file).id]));
  const templates = new Map<string, (site: CompilerSite) => boolean>();
  const relationships: DependencyRelationship[] = [];
  const unresolvedCalls: (CompilerSite & { reason: "no-local-target" })[] = [];

  for (const document of documents) {
    const { mapping, script, scriptSetup, template } = document;
    const { file, originalLocation } = mapping;
    const owner = fileNode(file).id;
    const bindings = vueBindings(mapping, components, context.project.checker, index, declarations);
    const site = (offset: number) => ({ file, ...originalLocation(offset) });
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
  return { relationships, diagnostics, unresolvedCalls, inTemplate: (site: CompilerSite) => templates.get(site.file)?.(site) };
}
