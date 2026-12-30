import { basename } from "node:path";
import type { analyzeGitDiff } from "../analysis/git/git-diff.ts";
import type { testsForChanges, testsForSymbols } from "../analysis/test-prioritisation.ts";

export function gitDiffReport(result: ReturnType<typeof analyzeGitDiff>) {
  const { configPath, root, comparison, diagnostics, changes, files, symbols } = result;
  return { configPath, repository: basename(root), comparison, diagnostics, changes, files, symbols };
}

export function symbolTestsReport(result: ReturnType<typeof testsForSymbols>) {
  const { configPath, targetIds, diagnostics, warnings, tests } = result;
  return { configPath, advisory: true as const, targetIds, ...(diagnostics && { diagnostics }), warnings, tests };
}

export function changeTestsReport(result: ReturnType<typeof testsForChanges>) {
  const { configPath, comparison, targetIds, diagnostics, warnings, tests } = result;
  return { configPath, advisory: true as const, comparison, targetIds, diagnostics, warnings, tests };
}

export type GitDiffReport = ReturnType<typeof gitDiffReport>;
export type SymbolTestsReport = ReturnType<typeof symbolTestsReport>;
export type ChangeTestsReport = ReturnType<typeof changeTestsReport>;
export type TestsReport = SymbolTestsReport | ChangeTestsReport;
