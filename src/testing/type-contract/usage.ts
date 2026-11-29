import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import {
  assertScopeReady,
  defineProjectScope,
  SCOPE_COLUMN_TYPE,
  type ScopeColumnType,
  type ScopeReadyOptions,
  withCrossScope,
  withScope,
} from '../../index';

/**
 * The type contract of the public API (compiled by the spec `type-contract.spec.ts`
 * and `pnpm typecheck`): the `@ts-expect-error` lines are what the types must
 * reject; without an error on such a line the compiler itself answers TS2578.
 */
export async function contract(pool: Pool, anyColumnType: ScopeColumnType): Promise<void> {
  const db = drizzle({ client: pool });
  const uuidScope = defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables: ['items'],
  });
  const bigintScope = defineProjectScope({
    setting: 'app.tenant_id',
    column: 'tenant_id',
    columnType: 'bigint',
    tables: ['items'],
  });
  const wideScope = defineProjectScope({
    setting: 'app.org_id',
    column: 'org_id',
    columnType: anyColumnType,
    tables: ['items'],
  });
  await withScope(db, uuidScope, '0a0a0a0a-0000-4000-8000-00000000000a', async () => 1);
  // @ts-expect-error — a number for a uuid scope is rejected by the types, not only by the runtime
  await withScope(db, uuidScope, 42, async () => 1);
  await withScope(db, bigintScope, 42n, async () => 1);
  await withScope(db, bigintScope, 42, async () => 1);
  // The column type is known only as a union — the check is left to the runtime.
  await withScope(db, wideScope, 42, async () => 1);
  // @ts-expect-error — resetSession: false is rejected by the types
  await withScope(db, uuidScope, 'x', async () => 1, { resetSession: false });
  await withScope(db, uuidScope, 'x', async () => 1, { resetSession: true, statementTimeoutMs: 1000 });
  // @ts-expect-error — nested is decided by the scope, not by the caller
  await withScope(db, uuidScope, 'x', async () => 1, { nested: 'savepoint' });
  await withCrossScope(db, uuidScope, { reason: 'nightly cleanup of old documents' }, async () => 1, {
    // @ts-expect-error — resetSession: false is rejected by the types for cross-scope access too
    resetSession: false,
  });
  const options: ScopeReadyOptions = { timeoutMs: 1000, canonicalFrom: pool };
  await assertScopeReady(pool, uuidScope, options);
}
