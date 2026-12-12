// Keep the inventory independent of test registration so dropped or skipped cases fail the audit.
export const requiredCases: Readonly<Record<string, readonly string[]>> = {
  "impact.ts": [
    "impact / counts each reachable symbol once at its minimum reverse distance",
    "paths / explains each hop in order with the call sites from the source",
    "impact / isolated change has no dependents",
  ],
  "cycles.ts": [
    "cycles / same-depth edge and diamond can still be acyclic",
    "cycles / groups overlapping loops and keeps import cycles and call recursion distinct",
    "cycles / breaking the return edge dissolves the component",
    "cycles / reports all relationship kinds internal to a mixed component",
  ],
  "git-diff.ts": [
    "git / HEAD to INDEX chooses the correct staged and unstaged declarations",
    "git / HEAD to WORKTREE chooses the correct staged and unstaged declarations",
    "git / clean tree and a comment-only line shift yield no changed declarations",
    "git / commit against its parent maps added and deleted declarations and baseline callers",
    "git / branch endpoints exclude changes exclusive to the checked-out tree",
    "git / proposed patch is compared to its baseline while a different edit stays on disk",
    "git / impact includes lost and gained paths from the two graphs",
    "git / signature-only edit maps to the correct declaration across same-named exports",
    "git / redirecting an import changes its consumer and preserves reverse impact",
    "git / swapping two imported targets changes their shared caller",
    "git / whitespace and ordinary comments inside declarations do not change impact",
    "git / JSX comments are ignored while rendered spaces remain significant",
    "git / syntax boundaries, literals, directives and binding keywords remain significant",
  ],
  "dashboard.mjs": [
    "dashboard / homepage shows a graph and opens the diff view",
    "graph / renders the symbols, typed edges and distance groups",
    "graph / wide rows scroll inside the graph and both ends remain selectable",
    "paths / selecting a graph node shows its ordered hops and every evidence location",
    "graph / switching to the diff and refocusing the changed symbol resets the path",
    "cycles / exposes a call cycle in the selected impact view",
    "dashboard / opens the configured local repository and reports both changed files",
    "dashboard / warns about incomplete analysis and separates diagnostics by snapshot",
  ],
};
