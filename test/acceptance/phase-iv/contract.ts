export const testCases = {
  "prioritisation.ts": [
    "tests / existing graph links test files through helpers with source evidence",
    "tests / ranks direct before transitive calls and explains repeated sites and every hop",
    "tests / merges duplicate targets and ranks ties deterministically without losing reasons",
    "tests / separates staged changes from worktree changes and preserves deleted paths",
    "tests / returns advisory empty results and surfaces incomplete project diagnostics",
    "tests / warns when supported tests exist only in the baseline",
    "tests / includes a newly added target and test using only head evidence",
    "tests / rejects conflicting modes and unknown targets",
    "tests / supports Git revisions and isolated patches without changing the checkout",
    "tests / detects a local dependency moving between call sites without a change to the caller text",
    "tests / keeps genuine helper paths when a skipped registration calls the target directly",
  ],
  "discovery.ts": [
    "frameworks / Vitest each recognises imported aliases and rejects skipped and local lookalikes",
    "tests / accuracy matches labelled call sites and controlled failures",
  ],
} as const;

// This inventory is independent of test registration. Keep every roadmap area mandatory.
export const requiredCases: Readonly<Record<string, readonly string[]>> = {
  "history.ts": [
    "history / counts semantic edits and reversions with commit evidence and unique dependents",
    "history / counts module pairs once per commit and excludes cosmetic changes",
    "history / uses only the requested range and leaves staged and unstaged edits intact",
    "history / preserves additions and deletions even when both endpoints lack the symbol",
    "history / distinguishes frequently changed shared dependencies from equally busy isolated symbols",
  ],
  "exposure.ts": [
    "exposure / deduplicates diamonds and explains normalized scores without history or coverage",
    "exposure / combines change frequency with measured coverage and distinguishes unknown from zero",
    "exposure / excludes self reachability in cycles and handles a singleton denominator",
    "exposure / rejects out-of-range coverage instead of publishing a misleading score",
  ],
  ...testCases,
  "incremental.ts": [
    "incremental / persists a warm graph and reuses untouched files across processes",
    "incremental / same size and timestamp edits replace stale edges without rebuilding unrelated files",
    "incremental / exported type changes invalidate unchanged callers and recovery clears diagnostics",
    "incremental / discovers new imports and drops deleted targets, edges and evidence",
    "incremental / re-resolves imports after inherited compiler path changes",
    "incremental / notices external declaration changes and never reuses a different project by path alone",
  ],
  "ci.ts": [
    "ci / reports an empty comparison without failing on existing compiler errors",
    "ci / compares named commits reproducibly with impact and test evidence despite a dirty checkout",
    "ci / emits actionable JSON on policy failure and keeps the default advisory",
    "ci / invalid revisions are operational errors and cannot masquerade as clean reports",
  ],
  "frameworks.ts": [
    "frameworks / JSX follows re-exported components but excludes a shadowing parameter",
    "frameworks / Electron connects literal channels to handlers and excludes unrelated and dynamic invocations",
    "frameworks / MDX preserves render evidence in the document and ignores fenced examples",
    "frameworks / Next App Router infers nested layouts across route groups without including sibling layouts",
  ],
};
