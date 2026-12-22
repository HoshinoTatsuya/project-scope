/**
 * The name the server gives a constraint without one: `table_columns_label`, cut to 63 bytes the way the server cuts
 * it (the longer of the two parts loses its end), with 1, 2, … after the label while the name is taken.
 */
export function generatedConstraintName(
  table: string,
  columns: readonly string[],
  label: 'pkey' | 'key' | 'fkey',
  taken: (name: string) => boolean,
): string {
  const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
  const bare = table.slice(table.lastIndexOf('.') + 1);
  for (let pass = 0; ; pass += 1) {
    const tail = `_${label}${pass === 0 ? '' : pass}`;
    let first = bare;
    let second = label === 'pkey' ? '' : columns.join('_');
    const room = 63 - tail.length - (second === '' ? 0 : 1);
    while (bytes(first) + bytes(second) > room) {
      if (bytes(first) > bytes(second)) {
        first = [...first].slice(0, -1).join('');
      } else {
        second = [...second].slice(0, -1).join('');
      }
    }
    const name = `${first}${second === '' ? '' : `_${second}`}${tail}`;
    if (!taken(name)) {
      return name;
    }
  }
}
