import type { Pool } from 'pg';

/** The row bodies of a table visible to the pool without context and without a transaction. */
export const bodiesOf = async (pool: Pool, table: string): Promise<string[]> => {
  const { rows } = await pool.query<{ body: string }>(`SELECT body FROM ${table} ORDER BY body`);
  return rows.map((row) => row.body);
};
