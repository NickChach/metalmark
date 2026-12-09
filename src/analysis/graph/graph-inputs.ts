import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import { collectTypeScriptCalls } from "../relationships/calls/typescript-calls.ts";
import { collectTypeScriptImports } from "../relationships/imports/typescript-imports.ts";
import { collectTypeScriptTypeRelationships } from "../relationships/types/typescript-type-dependencies.ts";
import { collectTypeScriptRenderRelationships } from "../relationships/typescript-jsx-dependencies.ts";
import { collectTypeScriptTests } from "../relationships/typescript-tests.ts";
import { collectTypeScriptValueRelationships } from "../relationships/values/typescript-value-dependencies.ts";
import { indexTypeScriptDeclarations } from "../symbols/typescript-declaration-index.ts";
import {
  collectInferredSymbolTypes, formatInferredSymbolTypes, isValueTypeDependencySource, type ReportedSymbol,
} from "../symbols/typescript-inferred-types.ts";
import { collectParameterSignatures } from "../symbols/typescript-parameters.ts";

export interface GraphOptions {
  includeParameterSignatures?: boolean;
  includeInferredTypes?: boolean;
}

export function collectGraphInputs(
  context: TypeScriptProjectContext,
  { includeParameterSignatures = true, includeInferredTypes = true }: GraphOptions,
) {
  const index = indexTypeScriptDeclarations(context);
  const { checker, program } = context.project;
  const inferredTypes = collectInferredSymbolTypes(
    checker, index, includeInferredTypes ? undefined : isValueTypeDependencySource,
  );
  const symbols: readonly ReportedSymbol[] = includeInferredTypes
    ? formatInferredSymbolTypes(checker, index.symbols, inferredTypes)
    : index.symbols;
  const calls = collectTypeScriptCalls(checker, index);
  const imports = collectTypeScriptImports(context, index);
  const renders = collectTypeScriptRenderRelationships(checker, index);
  const typeRelationships = collectTypeScriptTypeRelationships(checker, index, inferredTypes);
  const values = collectTypeScriptValueRelationships(checker, index);
  const tests = collectTypeScriptTests(program, checker, index);
  const moduleNodes = [...imports.nodes, ...renders.nodes, ...tests.nodes, ...values.nodes];
  const relationships: DependencyRelationship[] = [
    ...calls, ...imports.relationships, ...renders.relationships, ...typeRelationships, ...values.relationships,
    ...tests.relationships,
  ];
  return {
    symbols, moduleNodes, relationships,
    parameterSignatures: includeParameterSignatures ? collectParameterSignatures(checker, index) : undefined,
  };
}
