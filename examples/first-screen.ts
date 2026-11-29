import { defineProjectScope, scopePolicySql, withScope } from '@hoshinotatsuya/project-scope';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

const tenants = defineProjectScope({
  setting: 'app.tenant_id', column: 'tenant_id', columnType: 'uuid', tables: ['invoices'],
});
const invoices = pgTable('invoices', { id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

// In a migration: ENABLE + FORCE RLS, a policy that sees zero rows without a context, REVOKE TRUNCATE.
export const migrationSql = scopePolicySql(tenants);
// The query forgot `WHERE tenant_id = …` and still returns only this tenant's invoices.
export const listInvoices = (pool: Pool, tenantId: string) =>
  withScope(drizzle({ client: pool }), tenants, tenantId, (tx) => tx.select().from(invoices));
