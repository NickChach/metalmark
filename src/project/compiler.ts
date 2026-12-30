export { attributeMapperSources } from "./content-mappers/mapper-attribution.ts";
export { additionalMapperDiagnostics } from "./content-mappers/mapper-diagnostics.ts";
export { mapperRegistrations } from "./content-mappers/registrations.ts";
export {
  isContentMappedSource, sourceMappings, type MappedSource, type SourceMappings,
} from "./content-mappers/source-mappings.ts";
export { insideDirectory, readOptional } from "./project-files.ts";
export { collectTypeScriptProjectInspection } from "./project-inspection.ts";
export { startCompiler } from "./typescript-compiler.ts";
export { withTypeScriptProject, type TypeScriptProjectContext, type TypeScriptProjectQuery } from "./typescript-project.ts";
