import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "./git-repository.ts";

export interface GitDiffLine {
  kind: "context" | "deletion" | "addition";
  line: number;
  text: string;
}

export function diffLines(before: string, after: string, scratch: string): GitDiffLine[] {
  if (before === after) return [];
  writeFileSync(join(scratch, "before"), before);
  writeFileSync(join(scratch, "after"), after);
  const patch = runGit(scratch, [
    "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative",
    "--text", "--unified=3", "--", "before", "after",
  ], { allowDifference: true });

  const lines: GitDiffLine[] = [];
  let beforeLine = 0;
  let afterLine = 0;
  let inHunk = false;
  for (const row of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(row);
    if (hunk) {
      beforeLine = Number(hunk[1]);
      afterLine = Number(hunk[2]);
      inHunk = true;
    } else if (inHunk) {
      const text = row.slice(1).replace(/\r$/u, "");
      if (row.startsWith("-")) lines.push({ kind: "deletion", line: beforeLine++, text });
      if (row.startsWith("+")) lines.push({ kind: "addition", line: afterLine++, text });
      if (row.startsWith(" ")) {
        lines.push({ kind: "context", line: afterLine++, text });
        beforeLine++;
      }
    }
  }
  return lines;
}
