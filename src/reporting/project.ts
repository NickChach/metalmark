import type { GlobalConstructorEvidence } from "../graph/dependency-graph.ts";
import type { resolveTypeScriptCalls } from "../analysis/relationships/calls/typescript-calls.ts";
import type { listTypeScriptSymbols } from "../analysis/symbols/typescript-symbols.ts";
import type { inspectTypeScriptProject } from "../project/project-inspection.ts";

export function inspectionReport(result: ReturnType<typeof inspectTypeScriptProject>) {
  const { configPath, diagnostics, contentMappers, configFiles, rootFiles, sourceFiles, projectReferences } = result;
  return {
    configPath, ...(diagnostics && { diagnostics }), ...(contentMappers && { contentMappers }),
    configFiles, rootFiles, sourceFiles, projectReferences,
  };
}

export function symbolReport({ configPath, diagnostics, symbols, parameterSignatures }: ReturnType<typeof listTypeScriptSymbols>) {
  return { configPath, ...(diagnostics && { diagnostics }), symbols, parameterSignatures };
}

interface ResolvedCall {
  globalConstructor?: GlobalConstructorEvidence;
  callerId: string;
  calleeId: string;
  file: string;
  line: number;
  column: number;
}

export function callsReport(result: ReturnType<typeof resolveTypeScriptCalls>) {
  const { configPath, diagnostics, unresolvedCalls, callImplementations, relationships } = result;
  return {
    configPath, ...(diagnostics && { diagnostics }),
    ...(unresolvedCalls && { unresolvedCalls, callImplementations }),
    calls: relationships.map(({ from, to, evidence }): ResolvedCall => ({ callerId: from, calleeId: to, ...evidence })),
  };
}

export type InspectionReport = ReturnType<typeof inspectionReport>;
export type SymbolReport = ReturnType<typeof symbolReport>;
export type CallsReport = ReturnType<typeof callsReport>;
