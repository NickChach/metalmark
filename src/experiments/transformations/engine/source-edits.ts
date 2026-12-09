import type { SourceFile } from "typescript/ast";

export interface SourceEdit {
  source: SourceFile;
  start: number;
  end: number;
  replacement: string;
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
      let prefix = 0;
      while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
      let beforeEnd = before.length;
      let afterEnd = after.length;
      while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
        beforeEnd--;
        afterEnd--;
      }
      const beforeStart = edit.start + prefix;
      const shiftAfter = shift + after.length - before.length;
      ranges.push({
        editStart: edit.start,
        beforeStart,
        beforeEnd: edit.start + beforeEnd,
        afterStart: beforeStart + shift,
        afterEnd: edit.start + afterEnd + shift,
        shiftAfter,
      });
      shift = shiftAfter;
    }

    let content = source.text;
    for (const { start, end, replacement } of [...group].reverse()) {
      content = content.slice(0, start) + replacement + content.slice(end);
    }
    files.set(physicalPath, { path: source.fileName, content, ranges });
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
