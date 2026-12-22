/**
 * An SQL condition over `pg_constraint con`: the foreign key is judged by itself, not through the key it was copied
 * from.
 * - Copies of a key on partitions (`conparentid <> 0`) are skipped only when the original is judged too, that is when
 *   its relation on the same side (`conrelid` or `confrelid`) is among the judged ones (`$n::oid[]`). A listed partition
 *   whose root is outside the list has nothing but copies.
 * - A key declared `NOT ENFORCED` (Postgres 18) neither checks nor cascades. The column does not exist below 18, so it
 *   is read through `to_jsonb`.
 */
export function judgedKeysSql(side: 'conrelid' | 'confrelid', oids: string): string {
  return `con.contype = 'f'
        AND COALESCE(to_jsonb(con) ->> 'conenforced', 'true') = 'true'
        AND NOT EXISTS (SELECT 1 FROM pg_constraint original
                         WHERE original.oid = con.conparentid AND original.${side} = ANY(${oids}))`;
}
