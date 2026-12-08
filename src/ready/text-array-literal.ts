/**
 * A Postgres array literal of text values (`{"a","b"}`), cast in SQL (`$1::text[]`, `$1::oid[]`):
 * the query values stay plain text, whatever array serialisation a driver has. Every element is
 * quoted, so `NULL`, commas, braces and spaces are data; `"` and `\` are escaped.
 */
export function textArrayLiteral(values: readonly string[]): string {
  return `{${values.map((value) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',')}}`;
}
