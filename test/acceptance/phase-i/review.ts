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
    detail: "Phase I reports source evidence and compiler diagnostics. The calls command can list unlinked invocations. The whitepaper's broader confidence classifications and unresolved relationship inventory are outside the Phase I schema.",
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
  {
    id: "path-mapped-package-identity",
    status: "resolved",
    detail: "An extensionless path mapping could split a package node from the same package reached by direct imports.",
    evidence: "graph.IMPORTS.path-mapped-package",
  },
  {
    id: "wrapped-literal-module-loads",
    status: "resolved",
    detail: "Parentheses and type-only wrappers hid literal import and require specifiers.",
    evidence: "graph.IMPORTS.wrapped-literals",
  },
  {
    id: "default-expression-render-owner",
    status: "resolved",
    detail: "A directly default-exported arrow or function expression had no render owner. These renders belong to the containing file.",
    evidence: "graph.RENDERS.default-expressions",
  },
  {
    id: "mandatory-mdx-evidence",
    status: "resolved",
    detail: "The Phase I contract did not require evidence for the documented MDX graph and impact behavior.",
    evidence: "graph.mdx.cli-impact",
  },
  {
    id: "class-field-function-calls",
    status: "resolved",
    detail: "Calls inside arrows and function expressions assigned to class fields were missing from call and impact reports.",
    evidence: "graph.CALLS.class-field-functions",
  },
  {
    id: "inline-bridge-scope",
    status: "resolved",
    detail: "Inline Electron exposures depended on the entire preload file, linking unrelated renderers to each other's IPC handlers.",
    evidence: "graph.IPC.inline-context-bridge",
  },
  {
    id: "mdx-declaration-alias",
    status: "resolved",
    detail: "Runtime aliases resolved to an MDX declaration without a dependency on the document.",
    evidence: "graph.mdx.cli-impact",
  },
  {
    id: "node-callback-only",
    status: "resolved",
    detail: "Test selection omitted node:test registrations with an inline callback as their only argument.",
    evidence: "graph.TESTS.node-callback-only",
  },
  {
    id: "ipc-member-callbacks",
    status: "resolved",
    detail: "IPC registrations that passed indexed object methods or callable properties did not link the handler to the callback, so renderer impact was missed.",
    evidence: "graph.IPC.member-callback",
  },
  {
    id: "ipc-bridge-read-classification",
    status: "resolved",
    detail: "Context bridge analysis omitted static destructured reads and reported write-only accesses as dependencies.",
    evidence: "graph.IPC.bridge-reads",
  },
];
