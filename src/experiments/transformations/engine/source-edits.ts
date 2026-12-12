import type { SourceFile } from "typescript/ast";
import { matchInteriorText } from "./unchanged-text.ts";

export interface SourceEdit {
  source: SourceFile;
  start: number;
  end: number;
  replacement: string;
  preserveDiagnosticStart?: boolean;
}

interface ChangedRange {
  editStart: number;
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
  shiftAfter: number;
}

export interface EditedFile {
  path: string;
  content: string;
  ranges: ChangedRange[];
  diagnosticStarts: { before: number; after: number }[];
}

export function applySourceEdits(edits: readonly SourceEdit[], realpath: (path: string) => string) {
  const groups = new Map<string, SourceEdit[]>();
  for (const edit of edits) {
    const path = realpath(edit.source.fileName);
    const group = groups.get(path) ?? [];
    if (!group.some(({ start, end, replacement }) =>
      start === edit.start && end === edit.end && replacement === edit.replacement
    )) group.push(edit);
    groups.set(path, group);
  }

  const files = new Map<string, EditedFile>();
  for (const [physicalPath, group] of groups) {
    group.sort((left, right) => left.start - right.start || left.end - right.end);
    const source = group[0].source;
    let previous: SourceEdit | undefined;
    let shift = 0;
    const ranges: ChangedRange[] = [];
    const diagnosticStarts: EditedFile["diagnosticStarts"] = [];
    for (const edit of group) {
      if (edit.start < 0 || edit.end < edit.start || edit.end > source.text.length
        || (previous && (edit.start < previous.end || edit.start === previous.start)) || edit.source.text !== source.text) {
        throw new Error(`Invalid or overlapping source edits in ${source.fileName}.`);
      }
      previous = edit;

      // Diagnostics in text shared by both versions can still be matched.
      const before = source.text.slice(edit.start, edit.end);
      const after = edit.replacement;
      if (before === after) continue;
      if (edit.preserveDiagnosticStart) {
        diagnosticStarts.push({ before: edit.start, after: edit.start + shift });
      }
      let prefix = 0;
      while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
      let beforeEnd = before.length;
      let afterEnd = after.length;
      while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
        beforeEnd--;
        afterEnd--;
      }
      let beforeCursor = prefix;
      let afterCursor = prefix;
      for (const match of matchInteriorText(before.slice(prefix, beforeEnd), after.slice(prefix, afterEnd))) {
        addRange(prefix + match.before, prefix + match.after);
        beforeCursor = prefix + match.before + match.length;
        afterCursor = prefix + match.after + match.length;
      }
      addRange(beforeEnd, afterEnd);
      shift += after.length - before.length;

      function addRange(beforeLimit: number, afterLimit: number) {
        if (beforeCursor === beforeLimit && afterCursor === afterLimit) return;
        ranges.push({
          editStart: edit.start,
          beforeStart: edit.start + beforeCursor,
          beforeEnd: edit.start + beforeLimit,
          afterStart: edit.start + shift + afterCursor,
          afterEnd: edit.start + shift + afterLimit,
          shiftAfter: shift + afterLimit - beforeLimit,
        });
      }
    }

    let content = source.text;
    for (const { start, end, replacement } of [...group].reverse()) {
      content = content.slice(0, start) + replacement + content.slice(end);
    }
    files.set(physicalPath, { path: source.fileName, content, ranges, diagnosticStarts });
  }
  return files;
}

/** Map an unchanged position or the start of an edit to the edited text. */
export function editedOffset(offset: number, ranges: readonly ChangedRange[]): number {
  let first = 0;
  let last = ranges.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (ranges[middle].editStart < offset) first = middle + 1;
    else last = middle;
  }
  return offset + (ranges[first - 1]?.shiftAfter ?? 0);
}

export function baselineOffset(offset: number, ranges: readonly ChangedRange[], modified: boolean) {
  let shift = 0;
  for (const range of ranges) {
    const start = modified ? range.afterStart : range.beforeStart;
    if (offset < start) break;
    const end = modified ? range.afterEnd : range.beforeEnd;
    if (offset < end) return undefined;
    shift = range.shiftAfter;
  }
  return modified ? offset - shift : offset;
}
