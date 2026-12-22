import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import { nameParts } from './name-parts';

/**
 * Every name in an SQL text that can be a relation or a routine. `a.b.c` is either `database.schema.name` or
 * `schema.table.column`, and `a.b` either `schema.name` or `table.column`: all readings count, an extra one
 * makes the answer stricter, not softer.
 */
export function referencedNames(sql: string): string[] {
  const names = new Set<string>();
  for (const raw of sql.match(new RegExp(SQL_NAME_PATTERN.qualified, 'g')) ?? []) {
    const parts = nameParts(raw);
    for (const [from, to] of [
      [-2, undefined],
      [0, 2],
      [0, 1],
    ] as const) {
      const name = parts.slice(from, to);
      names.add(name.length === 2 && name[0] === 'public' ? (name[1] ?? '') : name.join('.'));
    }
  }
  return [...names];
}
