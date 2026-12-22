/**
 * A quoted identifier for the parser: with letters, digits, `_` and `$` only it stays as is, otherwise it becomes
 * `U&"…"`, the same name for the server and for `nameParts`, without a space, a parenthesis, a comma or a dot that the
 * patterns could read as SQL. `body` is the text between the quotes; `unicode` means it already follows `U&`, and its
 * backslashes are escapes.
 */
export function escapedIdentifier(body: string, unicode: boolean): string {
  const special = unicode ? /[^A-Za-z0-9_$\u0080-\uffff\\+"]/g : /[^A-Za-z0-9_$\u0080-\uffff"]/g;
  const escaped = body.replace(
    special,
    (char) => `\\${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
  );
  return escaped === body || unicode ? `"${escaped}"` : `U&"${escaped}"`;
}
