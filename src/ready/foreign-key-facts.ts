import type { ForeignKeyFacts } from '../types/foreign-key-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { judgedKeysSql } from './judged-keys-sql';
import { textArrayLiteral } from './text-array-literal';

/**
 * Foreign keys that reference the relations `oids`. Copies of keys on partitions are not separate: the key that is
 * declared is judged (`judgedKeysSql`).
 * "Paired" means the scope column of the referencing table stands in the key at the same
 * position as the scope column of the parent: then a row can reference only
 * a row of its own scope, and a cascade changes only the rows of the same scope.
 * "Moved" is what a paired key still does to the scope column itself: `SET DEFAULT` writes the column default (the rows
 * go to that scope, the server does not apply WITH CHECK to a cascade), `SET NULL` on a nullable column, and `SET
 * DEFAULT` on one without a default, leave the rows in no scope. `ON DELETE SET … (columns)` without the scope column does neither.
 */
export async function foreignKeyFacts(
  session: ScopeCatalogSession,
  column: string,
  oids: readonly string[],
): Promise<ForeignKeyFacts[]> {
  return factRows<ForeignKeyFacts>(
    session,
    `SELECT con.conname::text AS name, con.conrelid::regclass::text AS child, con.confrelid::regclass::text AS parent,
            EXISTS (SELECT 1 FROM unnest(con.conkey, con.confkey) AS k(c, p)
                      JOIN pg_attribute ac ON ac.attrelid = con.conrelid AND ac.attnum = k.c
                      JOIN pg_attribute ap ON ap.attrelid = con.confrelid AND ap.attnum = k.p
                     WHERE ac.attname = $1 AND ap.attname = $1) AS paired,
            (SELECT string_agg(e.event || CASE e.action WHEN 'd' THEN ' SET DEFAULT' ELSE ' SET NULL' END, ', ' ORDER BY e.event)
               FROM (VALUES ('ON DELETE', con.confdeltype::text, COALESCE(con.confdelsetcols, con.conkey)),
                            ('ON UPDATE', con.confupdtype::text, con.conkey)) AS e(event, action, columns)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attname = $1 AND a.attnum = ANY(e.columns)
              WHERE (e.action = 'd' AND (a.atthasdef OR NOT a.attnotnull)) OR (e.action = 'n' AND NOT a.attnotnull)) AS moved
       FROM pg_constraint con
      WHERE ${judgedKeysSql('confrelid', '$2::oid[]')} AND con.confrelid = ANY($2::oid[])`,
    [column, textArrayLiteral(oids)],
    'q.child, q.name',
  );
}
