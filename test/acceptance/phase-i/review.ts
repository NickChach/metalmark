interface ReviewItem {
  id: string;
  status: "open" | "resolved";
  detail: string;
  evidence?: string;
}

export const scopeDecisions: readonly ReviewItem[] = [
  {
    id: "static-evidence",
    status: "resolved",
    detail: "Phase I reports source evidence and compiler diagnostics. The general confidence classifications and unresolved-site inventories in the whitepaper are outside the README's Phase I schema.",
  },
  {
    id: "experiment-boundary",
    status: "resolved",
    detail: "Virtual snapshots and hypothetical transformation requirements are Phase II under the roadmap. The Phase I gate runs the existing full unit suite.",
  },
];

export const defects: readonly ReviewItem[] = [
  {
    id: "named-function-construction",
    status: "resolved",
    detail: "The call resolver dropped new expressions targeting local named JavaScript functions. The compiler accepted the fixture and the built CLI omitted the three function targets before the fix.",
    evidence: "graph.CALLS.function-construction",
  },
];
