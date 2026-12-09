interface TextMatch {
  before: number;
  after: number;
  length: number;
}

/** Match unchanged interior text without pairing individual characters inside different identifiers. */
export function* matchInteriorText(before: string, after: string): Iterable<TextMatch> {
  const tokens = (text: string) => [...text.matchAll(/[\p{ID_Continue}$]+|\s+|[^]/gu)];
  const left = tokens(before);
  const right = tokens(after);
  const columns = right.length + 1;
  const cells = (left.length + 1) * columns;
  // Keep the diagnostic comparison bounded for large replacement fragments.
  if (!left.length || !right.length || cells > 1_000_000) return;

  const lengths = new Uint32Array(cells);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      const cell = i * columns + j;
      lengths[cell] = left[i][0] === right[j][0]
        ? left[i][0].length + lengths[cell + columns + 1]
        : Math.max(lengths[cell + columns], lengths[cell + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i][0] === right[j][0]) {
      yield { before: left[i].index, after: right[j].index, length: left[i][0].length };
      i++;
      j++;
    } else if (lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
}
