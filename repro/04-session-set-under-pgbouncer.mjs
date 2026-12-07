// Pitfall 4: a session SET under PgBouncer in transaction mode hands the tenant to the next client.
// The pooler gives the server connection to another client after every transaction, and a session
// setting stays on that server connection: the next client's query runs with somebody else's tenant.
import { defineProjectScope, scopePolicySql, withScope } from '@hoshinotatsuya/project-scope';
import { drizzle } from 'drizzle-orm/node-postgres';

import {
  describeReadiness,
  expectAfter,
  expectBefore,
  line,
  outcomeOf,
  readiness,
  refusedWith,
  rowsText,
  run,
  side,
  title,
} from './lib/report.mjs';
import { createDatabase, createRole, poolOf, seedInvoices, TENANT } from './lib/stand.mjs';
import { INVOICES_TABLE, SETTING } from './lib/tutorial.mjs';

const scope = defineProjectScope({
  setting: SETTING,
  column: 'tenant_id',
  columnType: 'uuid',
  tables: ['invoices'],
});
const DATABASE = 'pooler_db';
const ROLE = 'pooler_app';
const READ = 'SELECT pg_backend_pid() AS pid, body FROM invoices ORDER BY body';

/** One request = its own client connection to PgBouncer, closed at the end of the request. */
const request = async (work) => {
  const pool = poolOf(DATABASE, ROLE, { viaPooler: true, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
};
const readOf = (result) => ({
  pid: result.rows[0]?.pid ?? null,
  bodies: result.rows.map((row) => row.body),
});
/** A request without a tenant: the setting as its server connection has it, then the forgotten-WHERE read. */
const untenanted = async (pool) => {
  const { pid, value } = (
    await pool.query('SELECT pg_backend_pid() AS pid, current_setting($1, true) AS value', [SETTING])
  ).rows[0];
  return { ...readOf(await pool.query(READ)), pid, value };
};

/** The options for withScope behind a transaction pooler (pg-runtime's transactionKeepingFailure). */
const POOLER = { transactionPooler: true };

await run(async () => {
  title('Pitfall 4: a session SET under PgBouncer (transaction mode) hands the tenant to the next client');
  await createRole(ROLE);
  await createDatabase(DATABASE, ROLE);
  await poolOf(DATABASE, ROLE).query(`${INVOICES_TABLE}\n${scopePolicySql(scope)}`);
  await seedInvoices(DATABASE);

  side(
    'BEFORE',
    '"SET app.tenant_id = ..." at the start of a request, the generated FORCE RLS policy in place',
  );
  // The application starts first: no request has run yet, so no server connection holds a session
  // value, and the startup check has nothing to see. It cannot see code that sends a session SET.
  const startupReady = await request((pool) => readiness(pool, scope));
  line(`assertScopeReady at startup, before any request: ${describeReadiness(startupReady)}`);
  const tenantA = await request(async (pool) => {
    await pool.query(`SET ${SETTING} = '${TENANT.a}'`);
    return readOf(await pool.query(READ));
  });
  line(`request of tenant A (server pid ${tenantA.pid}) reads ${rowsText(tenantA.bodies)}`);
  const leaked = await request(untenanted);
  line(
    `next request, no tenant set (server pid ${leaked.pid}): app.tenant_id = ${leaked.value}, reads ${rowsText(leaked.bodies)}`,
  );
  const leakedReady = await request((pool) => readiness(pool, scope));
  line(
    `assertScopeReady again, while the session value sits on the server connection: ${describeReadiness(leakedReady)}`,
  );
  expectBefore(
    startupReady === 'ready',
    'the startup check should pass before any request: a session SET that has not run is invisible to it',
  );
  expectBefore(leaked.pid === tenantA.pid, 'both requests should share one server connection');
  expectBefore(leaked.bodies.join() === 'a.1,a.2', "the next request should read tenant A's rows");
  await request((pool) => pool.query(`RESET ${SETTING}`));

  side('AFTER', 'withScope(db, scope, tenant, work, { transactionPooler: true })');
  const scoped = await request((pool) =>
    withScope(
      drizzle({ client: pool }),
      scope,
      TENANT.a,
      async (_tx, client) => readOf(await client.query(READ)),
      POOLER,
    ),
  );
  line(`withScope for tenant A (server pid ${scoped.pid}) reads ${rowsText(scoped.bodies)}`);
  const next = await request(untenanted);
  line(
    `next request, no tenant set (server pid ${next.pid}): app.tenant_id = '${next.value ?? ''}', reads ${rowsText(next.bodies)}`,
  );
  const sessionSets = [];
  for (const statement of [
    [`SET ${SETTING} = '${TENANT.b}'`],
    ['SELECT set_config($1, $2, false)', [SETTING, TENANT.b]],
  ]) {
    const outcome = await request((pool) =>
      outcomeOf(
        withScope(
          drizzle({ client: pool }),
          scope,
          TENANT.a,
          (_tx, client) => client.query(...statement),
          POOLER,
        ),
      ),
    );
    sessionSets.push(outcome);
    line(`a session "${statement[0]}" inside withScope: ${outcome}`);
  }
  const afterReady = await request((pool) => readiness(pool, scope));
  line(`assertScopeReady through the pooler: ${describeReadiness(afterReady)}`);
  expectAfter(
    refusedWith(leakedReady, 'context-outside-transaction'),
    'a session value on the server connection should be context-outside-transaction',
  );
  expectAfter(scoped.bodies.join() === 'a.1,a.2', 'withScope for tenant A should read a.1, a.2');
  expectAfter(next.pid === scoped.pid, 'the next request should get the same server connection');
  expectAfter(next.bodies.length === 0, 'the next request without a tenant should read zero rows');
  expectAfter(
    sessionSets.every((outcome) => outcome === 'refused (PoolerIncompatibleError)'),
    'a session SET inside withScope should be refused before it is sent',
  );
  expectAfter(afterReady === 'ready', 'the database should be ready through the pooler');
});
