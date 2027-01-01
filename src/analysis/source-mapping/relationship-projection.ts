import { sourceMappings, type TypeScriptProjectContext } from "../../project/compiler.ts";
import { reconcileVueRelationships } from "../frameworks/vue.ts";
import { indexTypeScriptDeclarations } from "../symbols/typescript-declaration-index.ts";
import { mappedDeclarations } from "./mapped-declarations.ts";
import type { RelationshipInputs } from "../relationships/relationship-inputs.ts";
import { mappedDependencies } from "./mapped-relationships.ts";

/** Project only after all consumers of compiler coordinates have finished. */
export function projectRelationships(context: TypeScriptProjectContext, inputs: RelationshipInputs) {
  const sources = sourceMappings(context);
  if (!sources.mapped.size) return;
  const index = indexTypeScriptDeclarations(context);
  const declarations = mappedDeclarations(index, sources);
  const projection = mappedDependencies(inputs, sources, declarations);
  return reconcileVueRelationships(context, sources, index, projection);
}
