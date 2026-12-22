import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import { relationPositions } from './relation-positions';
import { sqlObjectName } from './sql-object-name';

/**
 * What a statement does with tables under FORCE when it runs without a scope context: the server reports no error, the
 * rows are simply not there. `forced` gives the forced scope tables a relation is or reads (a view). An INSERT into a
 * scope table is not among the answers: a write without a context is refused loudly (42501). Null: nothing silent.
 */
export function silentReads(
  masked: string,
  forced: (name: string) => readonly string[],
): { readonly what: string; readonly outcome: string } | null {
  const change = MIGRATION_STATEMENT.dataChange.exec(masked);
  const refresh = MIGRATION_STATEMENT.refreshMaterializedView.exec(masked);
  const stored = MIGRATION_STATEMENT.storedQuery.exec(masked);
  if ((change === null && refresh === null && stored === null) || /\bWITH NO DATA$/i.test(masked)) {
    return null;
  }
  const names = (tables: readonly string[]): string => [...new Set(tables)].sort().join(', ');
  if (refresh !== null) {
    const view = sqlObjectName(refresh[1] ?? '');
    const read = forced(view);
    return read.length === 0
      ? null
      : { what: `REFRESH of ${view} reads ${names(read)}`, outcome: 'it stores zero rows of them' };
  }
  const positions = relationPositions(masked);
  const changed = positions.filter(({ changedBy }) => changedBy !== null && changedBy !== 'INSERT');
  const command = (changed[0]?.changedBy ?? change?.[1] ?? '').toUpperCase();
  const own = changed.flatMap(({ name }) => forced(name));
  if (own.length > 0) {
    return { what: `${command} on ${names(own)}`, outcome: 'it changes zero rows' };
  }
  const read = positions.filter(({ changedBy }) => changedBy === null).flatMap(({ name }) => forced(name));
  if (read.length === 0) {
    return null;
  }
  const target = changed[0]?.name;
  if (target !== undefined) {
    return {
      what: `${command} on ${target} reads ${names(read)}`,
      outcome: `it reads zero rows there, and a condition such as NOT IN is then true for every row of ${target}`,
    };
  }
  return {
    what: `${change === null ? (stored?.slice(1).find((verb) => verb !== undefined) ?? '').toUpperCase() : command} reads ${names(read)}`,
    outcome: 'it reads zero rows',
  };
}
