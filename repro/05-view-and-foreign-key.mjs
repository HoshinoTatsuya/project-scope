// Pitfall 5: a view owned by a superuser and a foreign key go around RLS.
// A view runs with its OWNER's rights unless it is created WITH (security_invoker = true), and the
// migrations usually run as a superuser, which owns the view. A plain view owned by a role that is
// subject to the policies filters correctly, until its owner changes: the script shows both. Foreign
// key checks and cascades always bypass row security: another tenant learns which ids exist and
// attaches rows to them.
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
import { asSuperuser, createDatabase, createRole, poolOf, seedInvoices, TENANT } from './lib/stand.mjs';
import { INVOICES_TABLE, inTenantTransaction, SETTING } from './lib/tutorial.mjs';

const scope = defineProjectScope({
  setting: SETTING,
  column: 'tenant_id',
  columnType: 'uuid',
  tables: ['invoices', 'payments'],
});
const ROLE = 'view_app';
/** The owner of the control view: no superuser, no BYPASSRLS, so the policies apply to it. */
const VIEW_OWNER = 'view_owner';
const MISSING_ID = 999_999;

/** The schema as a migration run by the superuser creates it; the application role gets plain grants. */
const migration = ({ invoicesKey, paymentsKey, viewOptions }) => `
  ${INVOICES_TABLE}
  ${invoicesKey}
  CREATE TABLE payments (id serial PRIMARY KEY, tenant_id uuid NOT NULL, invoice_id integer NOT NULL, amount integer NOT NULL);
  ${paymentsKey}
  CREATE VIEW invoice_list ${viewOptions} AS SELECT id, tenant_id, body FROM invoices;
  ${scopePolicySql(scope)}
  GRANT SELECT, INSERT, UPDATE, DELETE ON invoices, payments, invoice_list TO ${ROLE};
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE};
`;

const BEFORE = migration({
  invoicesKey: '',
  paymentsKey:
    'ALTER TABLE payments ADD FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE CASCADE;',
  viewOptions: '',
});
const AFTER = migration({
  invoicesKey: 'ALTER TABLE invoices ADD UNIQUE (tenant_id, id);',
  paymentsKey:
    'ALTER TABLE payments ADD FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE CASCADE;',
  viewOptions: 'WITH (security_invoker = true)',
});

const bodies = async (client, relation) =>
  (await client.query(`SELECT body FROM ${relation} ORDER BY body`)).rows.map((row) => row.body);
const pay = (pool, invoiceId, { rollback }) =>
  outcomeOf(
    inTenantTransaction(
      pool,
      TENANT.b,
      (client) =>
        client.query('INSERT INTO payments (tenant_id, invoice_id, amount) VALUES ($1, $2, 100)', [
          TENANT.b,
          invoiceId,
        ]),
      { rollback },
    ),
  );

/**
 * The control: the same plain view, owned by a role that is subject to the policies, reads through
 * them; handed to the superuser with ALTER VIEW ... OWNER TO, the same view reads every row. Why the
 * startup check refuses a plain view whoever owns it: the safety rests on the owner, which changes
 * without touching the view.
 */
const ownedViewCase = async (database, pool) => {
  await asSuperuser(
    `CREATE VIEW invoice_list_owned AS SELECT id, tenant_id, body FROM invoices;
     GRANT SELECT ON invoices TO ${VIEW_OWNER};
     ALTER VIEW invoice_list_owned OWNER TO ${VIEW_OWNER};
     GRANT SELECT ON invoice_list_owned TO ${ROLE};`,
    [],
    database,
  );
  const read = () => inTenantTransaction(pool, TENANT.b, (client) => bodies(client, 'invoice_list_owned'));
  const owned = await read();
  line(`the same plain view owned by "${VIEW_OWNER}" (no superuser, no BYPASSRLS): ${rowsText(owned)}`);
  await asSuperuser('ALTER VIEW invoice_list_owned OWNER TO postgres', [], database);
  const handedOver = await read();
  line(`that view after ALTER VIEW ... OWNER TO postgres: ${rowsText(handedOver)}`);
  return { owned, handedOver };
};

/** Tenant B's view of the data: the table, the view, and two payment attempts. */
const probe = async (database, ids, { ownedView = false } = {}) => {
  const pool = poolOf(database, ROLE);
  const { table, view } = await inTenantTransaction(pool, TENANT.b, async (client) => ({
    table: await bodies(client, 'invoices'),
    view: await bodies(client, 'invoice_list'),
  }));
  line(`tenant B reads the table invoices: ${rowsText(table)}`);
  line(`tenant B reads the view invoice_list: ${rowsText(view)}`);
  const owned = ownedView ? await ownedViewCase(database, pool) : undefined;
  const missing = await pay(pool, MISSING_ID, { rollback: true });
  line(`tenant B adds a payment to invoice id ${MISSING_ID} (no such invoice): ${missing}`);
  const foreign = await pay(pool, ids['a.1'], { rollback: false });
  line(`tenant B adds a payment to invoice id ${ids['a.1']} (tenant A's a.1, invisible to B): ${foreign}`);
  const countPayments = async () =>
    Number((await asSuperuser('SELECT count(*) AS n FROM payments', [], database)).rows[0].n);
  const paymentsBefore = await countPayments();
  await inTenantTransaction(pool, TENANT.a, (client) =>
    client.query('DELETE FROM invoices WHERE body = $1', ['a.1']),
  );
  const paymentsAfter = await countPayments();
  line(`tenant A deletes its invoice a.1: payments of tenant B ${paymentsBefore} -> ${paymentsAfter}`);
  return { pool, table, view, owned, missing, foreign, paymentsBefore, paymentsAfter };
};

await run(async () => {
  title('Pitfall 5: a view owned by a superuser and a foreign key go around RLS');
  await createRole(ROLE);
  await createRole(VIEW_OWNER);
  const prepare = async (database, sql) => {
    // The migrations run as the superuser "postgres": it owns the tables and the view.
    await createDatabase(database, 'postgres');
    await asSuperuser(sql, [], database);
    return seedInvoices(database);
  };
  const beforeIds = await prepare('view_before', BEFORE);
  const afterIds = await prepare('view_after', AFTER);

  side('BEFORE', 'generated FORCE RLS policies; a plain view; payments.invoice_id REFERENCES invoices (id)');
  const before = await probe('view_before', beforeIds, { ownedView: true });
  expectBefore(before.table.join() === 'b.1', 'the table should show tenant B only its row');
  expectBefore(before.view.length === 3, 'the view should show tenant B every row');
  expectBefore(
    before.owned.owned.join() === 'b.1',
    'a plain view owned by a role subject to the policies should show tenant B only its row',
  );
  expectBefore(
    before.owned.handedOver.length === 3,
    'the same view handed to the superuser should show tenant B every row',
  );
  expectBefore(before.missing === 'refused (23503)', 'a missing invoice should fail the key check');
  expectBefore(before.foreign === 'accepted', "a payment to tenant A's invoice should be accepted");
  expectBefore(
    before.paymentsAfter === before.paymentsBefore - 1,
    "tenant A's delete should cascade into B's row",
  );

  side(
    'AFTER',
    'view WITH (security_invoker = true); FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)',
  );
  const after = await probe('view_after', afterIds);
  const beforeReady = await readiness(before.pool, scope);
  line(`assertScopeReady on the BEFORE database: ${describeReadiness(beforeReady)}`);
  const afterReady = await readiness(after.pool, scope);
  line(`assertScopeReady on the AFTER database: ${describeReadiness(afterReady)}`);
  expectAfter(after.view.join() === 'b.1', 'the security_invoker view should show tenant B only its row');
  expectAfter(after.foreign === after.missing, "tenant A's invoice should look exactly like a missing one");
  expectAfter(
    after.paymentsBefore === 0 && after.paymentsAfter === 0,
    'no cross-tenant payment should exist',
  );
  expectAfter(refusedWith(beforeReady, 'view-not-invoker'), 'the plain view should be view-not-invoker');
  expectAfter(
    refusedWith(beforeReady, 'foreign-key-across-scopes'),
    'the single-column key should be foreign-key-across-scopes',
  );
  expectAfter(afterReady === 'ready', 'the AFTER database should be ready');
});
