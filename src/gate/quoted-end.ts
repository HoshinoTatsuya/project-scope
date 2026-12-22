/**
 * The index after the quoted fragment (`"…"` or `'…'`, a doubled quote is a character) that starts at `index`; the same
 * index when no fragment starts there. An unclosed one ends with the text: the statement splitter refuses it earlier.
 */
export function quotedEnd(text: string, index: number): number {
  const quote = text[index];
  if (quote !== '"' && quote !== "'") {
    return index;
  }
  let cursor = index + 1;
  while (cursor < text.length) {
    if (text[cursor] !== quote) {
      cursor += 1;
    } else if (text[cursor + 1] === quote) {
      cursor += 2;
    } else {
      return cursor + 1;
    }
  }
  return cursor;
}
