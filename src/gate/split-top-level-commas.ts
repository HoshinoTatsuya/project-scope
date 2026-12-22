import { quotedEnd } from './quoted-end';

/** The parts of a text by commas outside parentheses and quotes (CREATE TABLE elements, ALTER TABLE actions). */
export function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < text.length) {
    const next = quotedEnd(text, index);
    if (next > index) {
      index = next;
      continue;
    }
    const char = text[index];
    if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
    index += 1;
  }
  const last = text.slice(start).trim();
  if (last !== '') {
    parts.push(last);
  }
  return parts;
}
