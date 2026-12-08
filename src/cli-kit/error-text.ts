/**
 * An error as text by its FIELDS only: the message, and for driver errors the SQLSTATE or system code,
 * `detail` and `hint`; the `cause` chain is followed to a depth of 5. Never `util.inspect` or
 * `JSON.stringify` of the object: a WHATWG `URL` error keeps its input (with the password) in
 * `error.input`. The stack only when `debug` is set. Recognised by shape, not by `instanceof` (an
 * error from another realm is not an `Error` instance here).
 */
export function errorText(error: unknown, debug = false): string {
  const lines: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (typeof current !== 'object') {
      lines.push(`${depth === 0 ? '' : 'caused by: '}${String(current)}`);
      break;
    }
    const fields = current as Record<string, unknown>;
    const message = typeof fields.message === 'string' && fields.message !== '' ? fields.message : 'an error';
    const code = typeof fields.code === 'string' ? ` [${fields.code}]` : '';
    lines.push(`${depth === 0 ? '' : 'caused by: '}${message}${code}`);
    if (typeof fields.detail === 'string' && fields.detail !== '') {
      lines.push(`  detail: ${fields.detail}`);
    }
    if (typeof fields.hint === 'string' && fields.hint !== '') {
      lines.push(`  hint: ${fields.hint}`);
    }
    if (debug && typeof fields.stack === 'string') {
      lines.push(fields.stack);
    }
    current = fields.cause;
  }
  return lines.join('\n');
}
