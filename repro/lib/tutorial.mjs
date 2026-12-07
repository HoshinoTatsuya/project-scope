// The hand-written side, as RLS tutorials show it: one table, a tenant policy and a small wrapper
// that runs the work in a transaction with `set_config('app.tenant_id', id, true)`.
import { outcomeOf } from './report.mjs';

export const SETTING = 'app.tenant_id';

export const INVOICES_TABLE =
  'CREATE TABLE invoices (id serial PRIMARY KEY, tenant_id uuid NOT NULL, body text NOT NULL);';

/** The tutorial migration: ENABLE ROW LEVEL SECURITY and a policy on the tenant setting. */
export const TUTORIAL_POLICY = `
  ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON invoices
    USING (tenant_id = current_setting('${SETTING}')::uuid);
`;

/**
 * The tutorial wrapper: BEGIN, the tenant for this transaction only (`tenant === null` — no context at
 * all), the work, COMMIT; `rollback: true` undoes the work instead.
 */
export const inTenantTransaction = async (pool, tenant, work, { rollback = false } = {}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (tenant !== null) {
      await client.query('SELECT set_config($1, $2, true)', [SETTING, tenant]);
    }
    const result = await work(client);
    await client.query(rollback ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

/** The bodies a query WITHOUT `WHERE tenant_id = …` reads (the query that forgot the filter). */
export const selectBodies = async (client) =>
  (await client.query('SELECT body FROM invoices ORDER BY body')).rows.map((row) => row.body);

export const readBodies = (pool, tenant) => inTenantTransaction(pool, tenant, selectBodies);

/** Inserts an invoice of `rowTenant` in a transaction of `contextTenant`, then rolls it back. */
export const writeOutcome = (pool, contextTenant, rowTenant) =>
  outcomeOf(
    inTenantTransaction(
      pool,
      contextTenant,
      (client) => client.query("INSERT INTO invoices (tenant_id, body) VALUES ($1, 'written')", [rowTenant]),
      { rollback: true },
    ),
  );
