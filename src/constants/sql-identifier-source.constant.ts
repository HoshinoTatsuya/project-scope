/** One identifier: `U&"…"`, `"…"` or a bare word, where every character above ASCII is a letter. */
export const SQL_IDENTIFIER_SOURCE =
  '(?:[Uu]&"(?:[^"]|"")+"|"(?:[^"]|"")+"|[A-Za-z_\\u0080-\\uffff][A-Za-z0-9_$\\u0080-\\uffff]*)';
