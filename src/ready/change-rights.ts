import type { ChangeRights } from '../types/change-rights.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';
import { textArrayLiteral } from './text-array-literal';

/**
 * What the session (any role whose rights it can use) and each of `roles` may do to `relations`. A right on separate
 * columns comes with their names: `GRANT UPDATE (title)` does not start an `ON UPDATE CASCADE` of the key.
 */
export async function changeRights(
  session: ScopeCatalogSession,
  relations: readonly string[],
  roles: readonly string[],
): Promise<ChangeRights> {
  const rows = await factRows<{
    role: string;
    relation: string;
    event: string;
    columns: string[] | null;
  }>(
    session,
    `WITH who AS (
       SELECT 'session' AS label, r.oid FROM (${reachableRolesSql()}) AS r
       UNION ALL
       SELECT r.oid::text, r.oid FROM pg_roles r WHERE r.oid = ANY($2::oid[])
     )
     SELECT w.label AS role, c.oid::text AS relation, e.event,
            CASE WHEN has_table_privilege(w.oid, c.oid, e.event) THEN NULL
                 ELSE ARRAY(SELECT a.attname::text FROM pg_attribute a
                             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                               AND has_column_privilege(w.oid, c.oid, a.attnum, e.event) ORDER BY a.attnum) END AS columns
       FROM who w CROSS JOIN pg_class c
       CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS e(event)
      WHERE c.oid = ANY($1::oid[])
        AND CASE WHEN e.event IN ('DELETE', 'TRUNCATE') THEN has_table_privilege(w.oid, c.oid, e.event)
                 ELSE has_any_column_privilege(w.oid, c.oid, e.event) END`,
    [textArrayLiteral([...new Set(relations)]), textArrayLiteral([...new Set(roles)])],
    'q.role, q.relation, q.event',
  );
  // `session` stands for several roles: their rights add up.
  const rights = new Map<string, readonly string[] | null>();
  for (const row of rows) {
    const key = `${row.role}/${row.relation}/${row.event}`;
    const known = rights.get(key);
    rights.set(
      key,
      row.columns === null || known === null ? null : [...new Set([...(known ?? []), ...row.columns])],
    );
  }
  return rights;
}
