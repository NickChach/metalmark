interface ReviewItem {
  id: string;
  status: "resolved" | "open";
  detail: string;
  evidence: readonly [suite: string, test: string][];
}

export const defects: readonly ReviewItem[] = [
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
