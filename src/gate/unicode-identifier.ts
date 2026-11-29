/** The body of `U&"…"` without UESCAPE: `\XXXX`, `\+XXXXXX` and `\\` — as the server expands them. */
export function unicodeIdentifier(body: string): string {
  return body.replace(
    /\\(?:\\|\+([0-9A-Fa-f]{6})|([0-9A-Fa-f]{4}))/g,
    (whole, long?: string, short?: string) =>
      whole === '\\\\' ? '\\' : String.fromCodePoint(Number.parseInt(long ?? short ?? '', 16)),
  );
}
