// Pitfall 2: an isolation suite run as a superuser is green for the wrong reason.
// A superuser (and any BYPASSRLS role) is never subject to RLS, so the suite passes whether the
// application sets the tenant correctly or not, and whether the table has RLS at all.
import { defineProjectScope, scopePolicySql, withScope } from '@hoshinotatsuya/project-scope';
import { drizzle } from 'drizzle-orm/node-postgres';

import {
  describeReadiness,
  expectAfter,
  expectBefore,
  line,
  readiness,
  refusedWith,
  run,
  side,
  title,
} from './lib/report.mjs';
import { asSuperuser, createDatabase, createRole, poolOf, seedInvoices, TENANT } from './lib/stand.mjs';
import { INVOICES_TABLE, SETTING } from './lib/tutorial.mjs';

const scope = defineProjectScope({
  setting: SETTING,
  column: 'tenant_id',
  columnType: 'uuid',
  tables: ['invoices'],
});

const bodiesOf = (result) => result.rows.map((row) => row.body);
const LIST = 'SELECT body FROM invoices WHERE tenant_id = $1 ORDER BY body';
const CREATE = "INSERT INTO invoices (tenant_id, body) VALUES ($1, 'b.new')";

/**
 * The application code under test, as it is often first written: the tenant is set with `SET LOCAL`
 * through `pool.query`, that is OUTSIDE a transaction. PostgreSQL answers with a WARNING and keeps
 * nothing, so every query below runs without a tenant.
 */
const handWritten = {
  list: async ({ pool }, tenant) => {
    await pool.query(`SET LOCAL ${SETTING} = '${tenant}'`);
    return bodiesOf(await pool.query(LIST, [tenant]));
  },
  create: async ({ pool }, tenant) => {
    await pool.query(`SET LOCAL ${SETTING} = '${tenant}'`);
    await pool.query(CREATE, [tenant]);
  },
};

/** The same repository on withScope: the tenant is set for the transaction of the work. */
const scoped = {
  list: ({ db }, tenant) =>
    withScope(db, scope, tenant, async (_tx, client) => bodiesOf(await client.query(LIST, [tenant]))),
  create: ({ db }, tenant) =>
    withScope(db, scope, tenant, async (_tx, client) => {
      await client.query(CREATE, [tenant]);
    }),
};

/** The isolation suite of the application: three tests, each `true` when green. */
const suite = async (repository, connection, database) => {
  const tests = [
    async () => (await repository.list(connection, TENANT.a)).join() === 'a.1,a.2',
    async () => (await repository.list(connection, TENANT.b)).join() === 'b.1',
    async () => {
      await repository.create(connection, TENANT.b);
      return true;
    },
  ];
  let green = 0;
  for (const test of tests) {
    green += (await test().catch(() => false)) ? 1 : 0;
  }
  await asSuperuser("DELETE FROM invoices WHERE body = 'b.new'", [], database);
  return `${green}/${tests.length}`;
};

const connectionOf = (pool) => ({ pool, db: drizzle({ client: pool }) });

await run(async () => {
  title('Pitfall 2: an isolation suite run as a superuser is green for the wrong reason');
  await createRole('suite_app');
  await createRole('suite_bypass', 'NOSUPERUSER BYPASSRLS');
  const prepare = async (database, migration) => {
    await createDatabase(database, 'suite_app');
    await poolOf(database, 'suite_app').query(`${INVOICES_TABLE}\n${migration}`);
    await asSuperuser('GRANT SELECT, INSERT, UPDATE, DELETE ON invoices TO suite_bypass', [], database);
    await seedInvoices(database);
  };
  await prepare('suite_rls', scopePolicySql(scope));
  // The same table with no RLS at all: the migration that protects it was never applied.
  await prepare('suite_no_rls', '');
  const superuser = connectionOf(poolOf('suite_rls'));
  const app = connectionOf(poolOf('suite_rls', 'suite_app'));

  side('BEFORE', 'the suite connects as "postgres" (the docker image default superuser)');
  const superuserGreen = await suite(handWritten, superuser, 'suite_rls');
  line(`table with FORCE RLS and the generated policy: ${superuserGreen} tests green`);
  const noRlsGreen = await suite(handWritten, connectionOf(poolOf('suite_no_rls')), 'suite_no_rls');
  line(`same suite, table without any RLS:             ${noRlsGreen} tests green`);
  const appGreen = await suite(handWritten, app, 'suite_rls');
  line(
    `same suite as the application role:            ${appGreen} tests green (SET LOCAL outside a transaction kept nothing)`,
  );
  expectBefore(superuserGreen === '3/3', 'the superuser run should be green');
  expectBefore(noRlsGreen === '3/3', 'the superuser run should be green without RLS too');
  expectBefore(appGreen === '0/3', 'the application role should expose the broken context code');

  side('AFTER', 'the suite calls assertScopeReady(pool, scope) in beforeAll');
  const superuserReady = await readiness(superuser.pool, scope);
  line(`as "postgres":                 ${describeReadiness(superuserReady)}`);
  const bypassReady = await readiness(poolOf('suite_rls', 'suite_bypass'), scope);
  line(`as a BYPASSRLS role:           ${describeReadiness(bypassReady)}`);
  const appReady = await readiness(app.pool, scope);
  line(`as the application role:       ${describeReadiness(appReady)}`);
  const scopedGreen = await suite(scoped, app, 'suite_rls');
  line(`suite on withScope, application role: ${scopedGreen} tests green`);
  expectAfter(refusedWith(superuserReady, 'superuser'), 'a superuser pool should be refused with superuser');
  expectAfter(refusedWith(bypassReady, 'bypass-rls'), 'a BYPASSRLS pool should be refused with bypass-rls');
  expectAfter(appReady === 'ready', 'the application role should be ready');
  expectAfter(
    scopedGreen === '3/3',
    'the withScope repository should pass the suite under the application role',
  );
});
