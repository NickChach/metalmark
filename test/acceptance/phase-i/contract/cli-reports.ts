import { acceptance, acrossModules, unit, type Claim } from "./evidence.ts";

const graphSource = "Build the dependency graph";
const impactSource = "Find affected symbols or files";
const projectSource = "Inspect a TypeScript project";

export const cliAndReportClaims: readonly Claim[] = [
  {
    id: "cli.project-selection",
    deliverable: "cli",
    source: projectSource,
    promise: "Project commands default to the current directory's tsconfig.json and accept single-dash options.",
    cases: [
      acceptance("default-project", "Check implicit and explicit configs and filtered impact.", "cli.default-project"),
    ],
  },
  {
    id: "cli.calls",
    deliverable: "cli",
    source: "Resolve calls",
    promise: "The built calls command emits caller ID, target ID and one-based source evidence for each supported call site.",
    cases: acrossModules("cli.calls", "Check each annotated call site and respect the fixture's negative controls."),
  },
  {
    id: "cli.invalid-input",
    deliverable: "cli",
    source: impactSource,
    promise: "Reject missing inputs, invalid traversal options and unknown targets on clean projects with exit status one.",
    cases: [
      acceptance("no-project", "Explain how to select a config when there is no local tsconfig.json.", "cli.no-project"),
      acceptance("no-symbol", "Require a target ID for impact.", "cli.no-symbol"),
      acceptance("invalid-depth", "Reject a negative depth before running traversal.", "cli.invalid-depth"),
      acceptance("invalid-kind", "Reject an unknown edge filter before running traversal.", "cli.invalid-kind"),
      acceptance("unknown-target", "Explain the failed lookup when the configured project has no diagnostics.", "cli.unknown-target"),
    ],
  },
  {
    id: "cli.partial-results",
    deliverable: "cli",
    source: projectSource,
    promise: "Usable partial reports include compiler diagnostics. A failed target lookup with diagnostics produces a structured error and exit status one.",
    cases: [
      unit("partial", "A known target yields a report including syntax and unresolved-import diagnostics.", "cli/project-diagnostics",
        "impact includes syntax and unresolved import errors in a partial report"),
      unit("solution", "The solution warning survives a failed lookup and accompanies the structured error.", "cli/project-diagnostics",
        "solution config reports why the graph is empty and why impact cannot resolve a target"),
    ],
  },
  {
    id: "reports.diagnostics",
    deliverable: "reports",
    source: projectSource,
    promise: "Diagnostics reflect the configured program, use config-relative locations, and clear after the underlying error is fixed.",
    cases: [
      acceptance("checked-declaration", "With skipLibCheck false, match the pinned compiler's declaration diagnostic.", "diagnostics.skip-lib-check.false"),
      acceptance("skipped-declaration", "With skipLibCheck true, match the compiler's empty diagnostics.", "diagnostics.skip-lib-check.true"),
      acceptance("recovery", "Removing a declaration error clears the diagnostics.", "diagnostics.recovery"),
      ...acrossModules("diagnostics.signature-change", "After a signature change, the expected call site receives a diagnostic."),
      unit("deduplication", "A diagnostic reported by overlapping compiler passes appears once.", "project/diagnostics",
        "ingestion lists each overlapping compiler diagnostic once"),
      ...["declaration", "composite"].map(option => unit(option, "Report errors discovered during declaration checking.",
        "project/diagnostics",
        `ingestion reports declaration diagnostics with {"${option}":true}`)),
    ],
  },
  {
    id: "reports.integrity",
    deliverable: "reports",
    source: graphSource,
    promise: "Machine-readable reports agree on symbol identity, call sites and parameter signatures, preserve evidence and repeat for identical input.",
    cases: [
      acceptance("graph", "Graph nodes include all symbols, have unique IDs, and contain every endpoint.", "reports.graph-integrity"),
      acceptance("parameters", "Graph and symbols reports return identical parameter signatures.", "reports.parameter-agreement"),
      acceptance("calls", "Graph call sites and the calls report match in both directions.", "reports.call-agreement"),
      acceptance("target-ids", "The impact report identifies the requested target.", "reports.targets"),
      acceptance("repeatability", "Unchanged input yields identical graph data.", "reports.repeatability"),
      unit("aggregation", "A dependency edge aggregates multiple sites, retains self-dependencies and keeps isolated symbols.",
        "analysis/graph/nodes-and-edges",
        "builds one typed edge per dependency and preserves call sites, recursion and isolated symbols"),
      unit("order", "Evidence sorts by file, line, and column.",
        "graph/dependency-graph", "sorts evidence on a shared edge by file, line, and column"),
    ],
  },
];
