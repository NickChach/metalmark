interface CopiedText {
  generatedStart: number;
  originalStart: number;
  length: number;
}

function lineStarts(text: string, separator: RegExp) {
  return [0, ...Array.from(text.matchAll(separator), match => match.index + match[0].length)];
}

function lastIndexAtOrBefore(length: number, atOrBefore: (index: number) => boolean) {
  let start = 0;
  let end = length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (atOrBefore(middle)) start = middle + 1;
    else end = middle;
  }
  return start - 1;
}

export function createMdxProjectionWriter(source: string) {
  const chunks: string[] = [];
  const copied: CopiedText[] = [];
  const originalLines = lineStarts(source, /\r\n|[\r\n]/gu);
  let length = 0;
  function emit(text: string, originalStart?: number) {
    if (text && originalStart !== undefined) copied.push({ generatedStart: length, originalStart, length: text.length });
    chunks.push(text);
    length += text.length;
  }

  // MDX removes Markdown container prefixes from multiline expressions. Match their
  // normalized lines back within the node's original span to recover the columns.
  function emitValue(value: string, start: number, end: number) {
    const lines = value.split(/\r\n|[\r\n]/u);
    const firstLine = lastIndexAtOrBefore(originalLines.length, index => originalLines[index] <= start);
    for (const [index, line] of lines.entries()) {
      if (index) emit("\n");
      const from = index === 0 ? start : originalLines[firstLine + index];
      if (from === undefined) {
        emit(line);
        continue;
      }
      const next = originalLines[firstLine + index + 1] ?? source.length;
      const text = source.slice(from, Math.min(next, end)).replace(/\r?\n$|\r$/u, "");
      const match = text.endsWith(line) ? text.length - line.length : text.indexOf(line);
      emit(line, match >= 0 ? from + match : undefined);
    }
  }

  function finish() {
    const text = chunks.join("");
    const generatedLines = lineStarts(text, /\r\n|[\r\n\u2028\u2029]/gu);
    return {
      text,
      originalLocation(line: number, column: number) {
        const offset = generatedLines[line - 1] + column - 1;
        const index = lastIndexAtOrBefore(copied.length, index => copied[index].generatedStart <= offset);
        const span = copied[index];
        if (!span || offset >= span.generatedStart + span.length) return undefined;
        const originalOffset = span.originalStart + offset - span.generatedStart;
        const originalLine = lastIndexAtOrBefore(originalLines.length, index => originalLines[index] <= originalOffset);
        return { line: originalLine + 1, column: originalOffset - originalLines[originalLine] + 1 };
      },
    };
  }

  return { emit, emitValue, finish };
}
