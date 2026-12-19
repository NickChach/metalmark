import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SpanMapFidelity, SyntaxKind, type SourceFile } from "typescript/ast";
import { isIdentifier } from "typescript/ast/is";
import type { Project } from "typescript/sync";
import { resolveAlias } from "../../../src/analysis/syntax/typescript-bindings.ts";
import { walkTypeScriptNodes } from "../../../src/analysis/syntax/typescript-ast.ts";

export function mappedFile(root: string, project: Project, source: SourceFile) {
  const { spanMap, originalText, fileName, virtualFileName, contentMapper, supplementalSourceFileNames } = source;
  assert.ok(spanMap && virtualFileName && contentMapper);
  const bindings: {
    token: string; original: string; offset: number; line: number; column: number; fidelity: string;
    parent: string; target?: string; declarations?: string[];
  }[] = [];
  walkTypeScriptNodes(source.statements, node => {
    if (!isIdentifier(node)) return;
    const { range, fidelity } = spanMap.virtualToOriginalSpan({ pos: node.getStart(source), end: node.end });
    if (fidelity === SpanMapFidelity.None) return;
    const symbol = resolveAlias(project.checker, project.checker.getSymbolAtLocation(node));
    const lines = originalText.slice(0, range.pos).split("\n");
    bindings.push({
      token: node.text, original: originalText.slice(range.pos, range.end), offset: range.pos,
      line: lines.length, column: lines.at(-1)!.length + 1, fidelity: SpanMapFidelity[fidelity],
      parent: SyntaxKind[node.parent.kind], target: symbol?.name,
      declarations: symbol?.declarations.map(handle => relative(root, handle.path)),
    });
  });
  return {
    file: relative(root, fileName), virtual: relative(root, virtualFileName), contentMapper,
    supplemental: supplementalSourceFileNames?.map(path => relative(root, path)) ?? [],
    originalText, generatedText: source.text, segments: spanMap.segments, bindings,
  };
}

// Read the calling process's descendants only. Go can spawn a child on any OS thread.
function processInfo(pid: number) {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  return {
    pid, name: /^Name:\s*(.+)$/m.exec(status)?.[1], state: /^State:\s*(\w)/m.exec(status)?.[1],
    rssKiB: Number(/^VmRSS:\s*(\d+)/m.exec(status)?.[1] ?? 0),
  };
}

export function descendants(pid = process.pid, depth = 1): (ReturnType<typeof processInfo> & { depth: number })[] {
  const tasks = `/proc/${pid}/task`;
  const children = new Set<number>();
  for (const tid of readdirSync(tasks)) {
    try {
      const ids = readFileSync(`${tasks}/${tid}/children`, "utf8").trim();
      if (ids) for (const id of ids.split(/\s+/)) children.add(Number(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return [...children].flatMap(id => [{ ...processInfo(id), depth }, ...descendants(id, depth + 1)]);
}

export async function checkDisposal(samples: ReturnType<typeof descendants>) {
  const start = performance.now();
  for (;;) {
    const remaining = samples.flatMap(({ pid }) => {
      try {
        return [processInfo(pid)];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    });
    if (!remaining.length || performance.now() - start > 5000) {
      assert.ok(remaining.every(child => child.state === "Z"), JSON.stringify(remaining));
      return { elapsedMs: Math.round(performance.now() - start), remaining };
    }
    await delay(25);
  }
}
