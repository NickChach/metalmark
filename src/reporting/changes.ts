import { basename } from "node:path";
import type { analyzeGitDiff, GitComparison, testsForChanges, testsForSymbols } from "../changes.ts";

function comparisonSelectors(request: GitComparison): GitComparison {
  return "patch" in request
    ? { base: request.base, patch: request.patch }
    : { base: request.base, head: request.head };
}

export function gitDiffReport(result: ReturnType<typeof analyzeGitDiff>) {
  const { configPath, root, comparison, diagnostics, changes, files, symbols } = result;
  return { configPath, repository: basename(root), comparison: comparisonSelectors(comparison), diagnostics, changes, files, symbols };
}

export function symbolTestsReport(result: ReturnType<typeof testsForSymbols>) {
  const { configPath, targetIds, diagnostics, warnings, tests } = result;
  return { configPath, advisory: true as const, targetIds, ...(diagnostics && { diagnostics }), warnings, tests };
}

export function changeTestsReport(result: ReturnType<typeof testsForChanges>) {
  const { configPath, comparison, targetIds, diagnostics, warnings, tests } = result;
  return { configPath, advisory: true as const, comparison: comparisonSelectors(comparison), targetIds, diagnostics, warnings, tests };
}

export type GitDiffReport = ReturnType<typeof gitDiffReport>;
export type SymbolTestsReport = ReturnType<typeof symbolTestsReport>;
export type ChangeTestsReport = ReturnType<typeof changeTestsReport>;
export type TestsReport = SymbolTestsReport | ChangeTestsReport;
