import type { CompilerGraphInputs, OriginalGraphInputs } from "../graph/graph-input-types.ts";
import type { UnresolvedRelationship } from "../graph/unresolved.ts";
import type { UnresolvedCall } from "../relationships/calls/call-destination.ts";
import type { CallImplementation } from "../relationships/calls/typescript-call-candidates.ts";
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

function projectCallEvidence<T extends UnresolvedCall | UnresolvedRelationship>(
  projection: NonNullable<ReturnType<typeof projectRelationships>>,
  unresolved: T[] | undefined,
  implementations: CallImplementation[] | undefined,
) {
  const { callSignature } = projection.declarations;
  // A native call can reference a mapped signature in another file. Project
  // each declaration independently of the invocation and preserve ambiguity.
  type Evidence = NonNullable<UnresolvedCall["evidence"]>;
  function projectSignatures(input: Evidence): Evidence {
    const { signature, signatureCandidates, ...evidence } = input;
    if (signature) {
      const mapped = callSignature(signature);
      return mapped ? { ...evidence, signature: mapped } : evidence;
    }
    if (signatureCandidates) {
      const mapped = signatureCandidates.map(callSignature);
      return mapped.every(item => item !== undefined) ? { ...evidence, signatureCandidates: mapped } : evidence;
    }
    return input;
  }
  const unresolvedCalls = unresolved && projection.unresolvedCalls(unresolved).map(site =>
    "evidence" in site && (site.evidence?.signature || site.evidence?.signatureCandidates)
      ? { ...site, evidence: projectSignatures(site.evidence) } : site);
  return {
    unresolvedCalls,
    callImplementations: implementations && projection.implementations(implementations),
  };
}

export function originalCallInputs(
  context: TypeScriptProjectContext, inputs: RelationshipInputs,
  calls: { unresolvedCalls?: UnresolvedCall[]; callImplementations?: CallImplementation[] },
) {
  const projection = projectRelationships(context, inputs);
  const { unresolvedCalls, callImplementations } = calls;
  if (!projection) return { relationships: inputs.relationships, unresolvedCalls, callImplementations, diagnostics: [] };
  return {
    relationships: projection.relationships.filter(edge => edge.kind === "CALLS"),
    ...projectCallEvidence(projection, unresolvedCalls, callImplementations),
    diagnostics: projection.diagnostics ?? [],
  };
}

export function originalGraphInputs(context: TypeScriptProjectContext, inputs: CompilerGraphInputs): OriginalGraphInputs {
  const projection = projectRelationships(context, inputs);
  if (!projection) return { ...inputs, diagnostics: [] };
  const { symbols, relocateHandler, parameterSignatures, declarationTexts } = inputs;
  const { declarations, moduleNodes, relationships } = projection;
  const { unresolvedCalls, callImplementations } = projectCallEvidence(projection, inputs.unresolved, inputs.callImplementations);
  return {
    symbols: declarations.symbols(symbols),
    callImplementations,
    unresolved: unresolvedCalls?.map((site): UnresolvedRelationship => {
      if (!("kind" in site)) return { ...site, kind: "CALLS" };
      return { ...site, from: site.from && declarations.publicId(site.from) };
    }).concat(projection.unresolvedImports),
    diagnostics: projection.diagnostics ?? [],
    moduleNodes, relationships,
    relocateHandler,
    parameterSignatures: parameterSignatures && declarations.signatures(parameterSignatures),
    declarationTexts: declarationTexts && declarations.texts(declarationTexts),
  };
}
