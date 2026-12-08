import type { findDependents, findDependentsByTarget } from "../../src/graph/dependency-traversal.ts";

interface ReportDiagnostics {
  diagnostics?: unknown[];
}

export type ImpactReport = ReturnType<typeof findDependents> & ReportDiagnostics;
export type PerTargetImpactReport = ReturnType<typeof findDependentsByTarget> & ReportDiagnostics;
