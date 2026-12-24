import type { TypeScriptProjectContext } from "../typescript-project.ts";
import { attributeMapperSources } from "./mapper-attribution.ts";

interface MapperInspection {
  package: string;
  version?: string;
  status: "active" | "disabled" | "failed";
  mappedSourceCount: number;
  mappedFiles: string[];
  incompleteFiles: string[];
}

export function inspectMappers(context: TypeScriptProjectContext): MapperInspection[] {
  return attributeMapperSources(context).map(entry => ({
    package: entry.package,
    status: entry.failed ? "failed" : context.runExternalCode ? "active" : "disabled",
    mappedSourceCount: entry.active.length,
    mappedFiles: entry.active.map(mapping => mapping.file).sort(),
    incompleteFiles: entry.incomplete.map(mapping => mapping.file).sort(),
    ...(entry.version && { version: entry.version }),
  }));
}
