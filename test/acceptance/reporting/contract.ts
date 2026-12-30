export const inventory = {
  "report-types.ts": ["every expected JSON document satisfies its exported report type"],
  "reports.ts": [
    "inspect", "symbols", "calls", "calls-expanded", "graph", "graph-expanded", "graph-revision",
    "impact", "impact-filtered", "cycles", "tests", "tests-changes", "diff",
    "experiment", "experiment-expanded", "graph-empty", "impact-unknown", "impact-diagnostics",
    "invalid arguments stay on stderr",
    "every JSON command is covered",
    "Reporting returns the public reports before CLI emission",
  ],
  "boundaries.ts": [
    "legacy report types and conversions leave the engine",
    "Reporting has a bound public interface and enforced dependencies",
    "internal resources cannot hide behind JSON serialisation",
  ],
};
