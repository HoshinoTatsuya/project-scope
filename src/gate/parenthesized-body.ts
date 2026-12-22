import { quotedEnd } from './quoted-end';

/** The content of the parentheses opened at the start of the text and the rest after them; unbalanced — null. */
export function parenthesizedBody(text: string): { readonly body: string; readonly rest: string } | null {
  if (!text.startsWith('(')) {
    return null;
  }
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const next = quotedEnd(text, index);
    if (next > index) {
      index = next;
      continue;
    }
    if (text[index] === '(') {
      depth += 1;
    } else if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) {
        return { body: text.slice(1, index), rest: text.slice(index + 1).trim() };
      }
    }
    index += 1;
  }
  return null;
}
