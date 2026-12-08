import type { ForeignKeyFacts } from '../types/foreign-key-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { textArrayLiteral } from './text-array-literal';

/**
 * Foreign keys that reference the relations `oids`. Copies of keys on partitions
 * (`conparentid <> 0`) are not separate: the key that is declared is judged.
 * "Paired" means the scope column of the referencing table stands in the key at the same
 * position as the scope column of the parent: then a row can reference only
 * a row of its own scope, and a cascade changes only the rows of the same scope.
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
                     WHERE ac.attname = $1 AND ap.attname = $1) AS paired
       FROM pg_constraint con
      WHERE con.contype = 'f' AND con.conparentid = 0 AND con.confrelid = ANY($2::oid[])`,
    [column, textArrayLiteral(oids)],
    'q.child, q.name',
  );
}
