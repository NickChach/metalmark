interface ReviewItem {
  id: string;
  status: "resolved" | "open";
  detail: string;
  evidence: readonly [suite: string, test: string][];
}

export const defects: readonly ReviewItem[] = [
  {
    id: "coordinated-move-origin-initialization",
    status: "resolved",
    detail: "Rewriting a runtime link could bypass initialization in the original module.",
    evidence: [["graph-comparison.ts", "graph comparison for coordinated move keeps origin initialization for runtime imports and re-exports"]],
  },
  {
    id: "coordinated-move-import-metadata",
    status: "resolved",
    detail: "A same-directory move could change the file identified by import.meta.",
    evidence: [["transformation-rejections.ts", "a same-directory coordinated move uses file-specific import metadata"]],
  },
  {
    id: "coordinated-rename-assignment-and-indexed-keys",
    status: "resolved",
    detail: "Coordinated rename missed namespace keys in destructuring assignments and indexed types.",
    evidence: [["transformation-diagnostics.ts", "coordinated rename preserves assignment targets and updates indexed namespace types"]],
  },
  {
    id: "coordinated-move-type-only-destination-binding",
    status: "resolved",
    detail: "Coordinated move could reuse a type-only alias for a dependency needed at runtime.",
    evidence: [["transformation-diagnostics.ts", "coordinated move upgrades an existing type-only import for a runtime use"]],
  },
  {
    id: "coordinated-move-merged-declarations",
    status: "resolved",
    detail: "Coordinated move could separate a function from a merged namespace.",
    evidence: [["transformation-rejections.ts", "a coordinated move would split merged function and namespace declarations"]],
  },
  {
    id: "experiment-mdx-only-snapshots",
    status: "resolved",
    detail: "Experiment sessions did not handle the compiler's no-input diagnostic when MDX remained.",
    evidence: [["overlay.ts", "MDX-only baselines and overlays retain the document without a no-input error"]],
  },
  {
    id: "coordinated-rename-static-members",
    status: "resolved",
    detail: "Coordinated rename missed namespace destructuring and wrapped literal references.",
    evidence: [["transformation-diagnostics.ts", "coordinated rename preserves a destructured local and updates wrapped namespace keys"]],
  },
  {
    id: "unchanged-interior-diagnostics",
    status: "resolved",
    detail: "A diagnostic on shared text within a replacement was reported in both deltas.",
    evidence: [["transformation-diagnostics.ts", "parameter changes preserve a diagnostic between changed types"]],
  },
  {
    id: "coordinated-rename-diagnostics-on-edited-names",
    status: "resolved",
    detail: "An unchanged diagnostic on a renamed call was counted as both introduced and resolved.",
    evidence: [
      ["transformation-diagnostics.ts", "coordinated rename preserves a diagnostic on the renamed call"],
      ["transformation-diagnostics.ts", "coordinated rename preserves a diagnostic on a renamed call after an earlier edit"],
    ],
  },
  {
    id: "mdx-directory-replacement",
    status: "resolved",
    detail: "Explicit virtual MDX additions disappeared beneath a removed directory.",
    evidence: [["overlay.ts", "replacing a directory preserves virtual MDX the same way as physical MDX"]],
  },
  {
    id: "coordinated-move-commonjs-globals",
    status: "resolved",
    detail: "Moves could silently change the value of a CommonJS path global.",
    evidence: [
      ["transformation-rejections.ts", "a cross-directory coordinated move uses the CommonJS directory global"],
      ["transformation-rejections.ts", "a same-directory coordinated move uses the CommonJS filename global"],
    ],
  },
  {
    id: "coordinated-move-explicit-module-extensions",
    status: "resolved",
    detail: "Valid .mts and .cts destinations were rejected when the original import was extensionless.",
    evidence: [
      ["transformation-diagnostics.ts", "coordinated move to an explicit .mts destination"],
      ["transformation-diagnostics.ts", "coordinated move to an explicit .cts destination"],
    ],
  },
];

export const scopeDecisions: readonly ReviewItem[] = [
  {
    id: "static-mdx-semantics",
    status: "resolved",
    detail: "Experiments compare static MDX type diagnostics at original source locations. Coordinated edits cover TypeScript sources. Framework-specific behavior belongs to Phase IV.",
    evidence: [["mdx-diagnostics.ts", "reports introduced and resolved MDX type errors when dependency edges survive"]],
  },
];
