import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { textArrayLiteral } from './text-array-literal';

/** The names of relations as `regclass` prints them, by oid. */
export async function relationNames(
  session: ScopeCatalogSession,
  oids: readonly string[],
): Promise<Map<string, string>> {
  const rows = await factRows<{ oid: string; name: string }>(
    session,
    'SELECT c.oid::text AS oid, c.oid::regclass::text AS name FROM pg_class c WHERE c.oid = ANY($1::oid[])',
    [textArrayLiteral([...new Set(oids)])],
    'q.oid',
  );
  return new Map(rows.map((row) => [row.oid, row.name]));
}
