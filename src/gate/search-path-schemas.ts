/**
 * The schemas of every `SET search_path` and `set_config('search_path', …)` in the text of a routine: its body looks up
 * the names without a schema there. `public` is how the gate reads such a name anyway.
 */
export function searchPathSchemas(text: string): string[] {
  const entry = `(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_$\\u0080-\\uffff][\\w$\\u0080-\\uffff]*)`;
  const clause = new RegExp(
    `\\bSET (?:LOCAL |SESSION )?"?search_path"? ?(?:TO|=) ?(${entry}(?: ?, ?${entry})*)|\\bset_config ?\\( ?'+search_path'+ ?, ?'+([^']*)'`,
    'gi',
  );
  const schemas = [...text.matchAll(clause)]
    .flatMap((match) => (match[1] ?? match[2] ?? '').split(','))
    .map((raw) => {
      const name = raw.trim();
      return /^['"]/.test(name) ? name.replace(/^['"]+|['"]+$/g, '') : name.toLowerCase();
    });
  return [...new Set(schemas)].filter(
    (schema) =>
      schema !== '' &&
      !['public', 'pg_catalog', 'pg_temp', '$user', 'default'].includes(schema.toLowerCase()),
  );
}
