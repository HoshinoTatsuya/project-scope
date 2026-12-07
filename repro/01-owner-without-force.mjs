// Pitfall 1: the table owner bypasses its own policies without FORCE ROW LEVEL SECURITY.
// The role that ran the migrations owns the table, and the application often connects as that role.
import { defineProjectScope, scopePolicySql } from '@hoshinotatsuya/project-scope';

import {
  describeReadiness,
  expectAfter,
  expectBefore,
  line,
  readiness,
  refusalMessage,
  refusedWith,
  rowsText,
  run,
  side,
  title,
} from './lib/report.mjs';
import { createDatabase, createRole, poolOf, seedInvoices, TENANT } from './lib/stand.mjs';
import { INVOICES_TABLE, readBodies, SETTING, TUTORIAL_POLICY, writeOutcome } from './lib/tutorial.mjs';

const scope = defineProjectScope({
  setting: SETTING,
  column: 'tenant_id',
  columnType: 'uuid',
  tables: ['invoices'],
});

await run(async () => {
  title('Pitfall 1: the table owner bypasses its own policies without FORCE ROW LEVEL SECURITY');
  // One role without superuser rights runs the migrations (so it owns the table) and serves the requests.
  await createRole('owner_app');
  const prepare = async (database, migration) => {
    await createDatabase(database, 'owner_app');
    const pool = poolOf(database, 'owner_app');
    await pool.query(`${INVOICES_TABLE}\n${migration}`);
    await seedInvoices(database);
    return pool;
  };
  const before = await prepare('owner_before', TUTORIAL_POLICY);
  const after = await prepare('owner_after', scopePolicySql(scope));

  side(
    'BEFORE',
    'ENABLE ROW LEVEL SECURITY + a tenant policy; role "owner_app" (no superuser) owns the table',
  );
  const beforeRows = await readBodies(before, TENANT.a);
  line(`tenant A's transaction, query without WHERE, reads ${rowsText(beforeRows)}`);
  const beforeWrite = await writeOutcome(before, TENANT.a, TENANT.b);
  line(`tenant A's transaction inserts a row of tenant B: ${beforeWrite}`);
  const beforeBare = await readBodies(before, null);
  line(`a transaction with no tenant at all reads ${rowsText(beforeBare)}`);
  expectBefore(beforeRows.includes('b.1'), 'the owner should read tenant B rows without FORCE');
  expectBefore(beforeWrite === 'accepted', 'the owner should write a tenant B row without FORCE');

  side('AFTER', 'scopePolicySql(scope): ENABLE + FORCE ROW LEVEL SECURITY, same owner');
  const afterRows = await readBodies(after, TENANT.a);
  line(`tenant A's transaction, query without WHERE, reads ${rowsText(afterRows)}`);
  const afterWrite = await writeOutcome(after, TENANT.a, TENANT.b);
  line(`tenant A's transaction inserts a row of tenant B: ${afterWrite}`);
  const afterBare = await readBodies(after, null);
  line(`a transaction with no tenant at all reads ${rowsText(afterBare)}`);
  const beforeReady = await readiness(before, scope);
  line(`assertScopeReady on the BEFORE database: ${describeReadiness(beforeReady)}`);
  // The message itself, as the application sees it at startup: every problem at once, with the fix.
  const beforeMessage = await refusalMessage(before, scope);
  for (const text of (beforeMessage ?? '').split('\n')) {
    line(`  ${text}`);
  }
  const afterReady = await readiness(after, scope);
  line(`assertScopeReady on the AFTER database: ${describeReadiness(afterReady)}`);
  expectAfter(afterRows.join() === 'a.1,a.2', 'tenant A should read exactly a.1, a.2');
  expectAfter(
    afterWrite === 'refused (42501)',
    'a tenant B row in tenant A transaction should be refused (42501)',
  );
  expectAfter(afterBare.length === 0, 'no tenant should read zero rows');
  expectAfter(
    refusedWith(beforeReady, 'owner-without-force'),
    'the BEFORE database should be owner-without-force',
  );
  expectAfter(afterReady === 'ready', 'the AFTER database should be ready');
  expectAfter(
    beforeMessage?.includes('[owner-without-force] invoices:') === true,
    'the refusal message should name owner-without-force for invoices',
  );
});
