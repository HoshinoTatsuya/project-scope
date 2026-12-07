// Pitfall 3: a policy written to tolerate a missing context returns every row.
// current_setting('app.tenant_id', true) is NULL in a fresh session and '' once any transaction of
// that session has set it; a policy that lets NULL through hands every row to a query without a tenant.
import { defineProjectScope, scopePolicySql } from '@hoshinotatsuya/project-scope';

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
import { INVOICES_TABLE, SETTING, selectBodies } from './lib/tutorial.mjs';

const scope = defineProjectScope({
  setting: SETTING,
  column: 'tenant_id',
  columnType: 'uuid',
  tables: ['invoices'],
});

/** "So that migrations and admin scripts still work without a tenant": NULL lets every row through. */
const tolerantPolicy = (name) => `
  ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
  ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
  CREATE POLICY ${name} ON invoices
    USING (current_setting('${SETTING}', true) IS NULL
           OR tenant_id = current_setting('${SETTING}', true)::uuid);
`;
/** The name scopePolicySql gives the policy: the check judges the expression, not only the name. */
const GENERATED_NAME = 'scope_app_tenant_id';

/**
 * One connection, two moments: a fresh session, then the same session after a tenant transaction
 * committed. Each time: the setting as the policy sees it, a read and a write with no tenant.
 */
const probe = async (pool) => {
  const client = await pool.connect();
  const moment = async () => {
    const setting = (await client.query('SELECT current_setting($1, true) AS value', [SETTING])).rows[0]
      .value;
    const read = await selectBodies(client).then(
      (bodies) => `reads ${rowsText(bodies)}`,
      (error) => `fails (${error.code}: ${error.message})`,
    );
    await client.query('BEGIN');
    const write = await outcomeOf(
      client.query("INSERT INTO invoices (tenant_id, body) VALUES ($1, 'written')", [TENANT.b]),
    );
    await client.query('ROLLBACK');
    return { setting: setting === null ? 'NULL' : `'${setting}'`, read, write };
  };
  try {
    const fresh = await moment();
    // A tenant request served by this connection: the tenant for its transaction only, as it should be.
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', [SETTING, TENANT.a]);
    await client.query('COMMIT');
    const used = await moment();
    return { fresh, used };
  } finally {
    client.release();
  }
};

const print = ({ fresh, used }) => {
  for (const [label, moment] of [
    ['fresh session', fresh],
    ['after a tenant transaction', used],
  ]) {
    line(`${label}: current_setting(..., true) = ${moment.setting}`);
    line(`  query without a tenant ${moment.read}; insert of a tenant B row: ${moment.write}`);
  }
};

await run(async () => {
  title('Pitfall 3: a policy written to tolerate a missing context returns every row');
  await createRole('tolerant_app');
  const prepare = async (database, migration) => {
    await createDatabase(database, 'tolerant_app');
    const pool = poolOf(database, 'tolerant_app', { max: 1 });
    await pool.query(`${INVOICES_TABLE}\n${migration}`);
    await seedInvoices(database);
    return pool;
  };
  const before = await prepare('tolerant_before', tolerantPolicy('tenant_isolation'));
  const after = await prepare('tolerant_after', scopePolicySql(scope));
  const renamed = await prepare('tolerant_renamed', tolerantPolicy(GENERATED_NAME));

  side('BEFORE', 'ENABLE + FORCE RLS, policy "current_setting(..., true) IS NULL OR tenant_id = ..."');
  const beforeProbe = await probe(before);
  print(beforeProbe);
  expectBefore(beforeProbe.fresh.setting === 'NULL', 'a fresh session should see NULL');
  expectBefore(
    beforeProbe.fresh.read === `reads ${rowsText(['a.1', 'a.2', 'b.1'])}`,
    'a fresh session should read every row',
  );
  expectBefore(beforeProbe.fresh.write === 'accepted', 'a fresh session should write any tenant');
  expectBefore(beforeProbe.used.setting === "''", 'a used session should see an empty string, not NULL');
  expectBefore(beforeProbe.used.read.startsWith('fails (22P02'), "a used session should fail to cast ''");

  side('AFTER', `scopePolicySql(scope): USING and WITH CHECK on NULLIF(current_setting(..., true), '')`);
  const afterProbe = await probe(after);
  print(afterProbe);
  const beforeReady = await readiness(before, scope);
  line(`assertScopeReady on the BEFORE database: ${describeReadiness(beforeReady)}`);
  const renamedReady = await readiness(renamed, scope);
  line(`assertScopeReady, the same policy named "${GENERATED_NAME}": ${describeReadiness(renamedReady)}`);
  const afterReady = await readiness(after, scope);
  line(`assertScopeReady on the AFTER database: ${describeReadiness(afterReady)}`);
  for (const [label, moment] of Object.entries(afterProbe)) {
    expectAfter(
      moment.read === `reads ${rowsText([])}`,
      `${label}: a query without a tenant should read zero rows`,
    );
    expectAfter(
      moment.write === 'refused (42501)',
      `${label}: a write without a tenant should be refused (42501)`,
    );
  }
  expectAfter(refusedWith(beforeReady, 'foreign-policy'), 'the tolerant policy should be a foreign-policy');
  expectAfter(
    refusedWith(renamedReady, 'policy-mismatch'),
    'the tolerant expression should be a policy-mismatch',
  );
  expectAfter(afterReady === 'ready', 'the AFTER database should be ready');
});
