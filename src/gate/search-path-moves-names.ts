/**
 * Whether a `search_path` value moves names without a schema away from public: the gate reads
 * `items` as `public.items`, while the server creates and looks up the name in the FIRST schema of the path.
 * Safe: `public` first, `"$user", public` (the default path — a role without
 * its own schema), `DEFAULT`. A value that cannot be parsed moves them
 * (cannot determine = a refusal).
 */
export function searchPathMovesNames(value: string | undefined): boolean {
  if (value === undefined) {
    return true;
  }
  const entries = value
    .split(',')
    .map((entry) =>
      entry
        .trim()
        .replace(/^'((?:[^']|'')*)'$/, '$1')
        .replace(/^"((?:[^"]|"")*)"$/, '$1')
        .trim(),
    )
    .filter((entry) => entry !== '');
  const [first, second] = entries.map((entry) => (entry === '$user' ? entry : entry.toLowerCase()));
  if (first === 'default' && entries.length === 1) {
    return false;
  }
  return !(first === 'public' || (first === '$user' && second === 'public'));
}
