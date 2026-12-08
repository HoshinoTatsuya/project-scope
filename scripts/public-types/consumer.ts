/**
 * A consumer of the PUBLISHED declarations (scripts/check-public-types.sh): compiled against the emitted `.d.ts`
 * once with drizzle-orm 0.45 and once with 1.0, with `skipLibCheck: false`, so a declaration that names a drizzle
 * type of only one line fails here instead of silently turning into `any` for the other line's consumers.
 */
import {
  assertScopeReady,
  defineProjectScope,
  SCOPE_COLUMN_TYPE,
  SCOPE_PROBLEM,
  ScopeNotReadyError,
  scopePolicySql,
  withCrossScope,
  withScope,
} from '@hoshinotatsuya/project-scope';
import {
  checkScopeCatalog,
  EXIT_CODE,
  readScopeConfig,
  type ScopeCatalogSession,
  type ScopeCheckReport,
  scopeConfig,
} from '@hoshinotatsuya/project-scope/check';
import { scopePgPolicies } from '@hoshinotatsuya/project-scope/drizzle';
import { evaluateScopeCoverage, readMigrationFiles, schemaScopeViolations } from '@hoshinotatsuya/project-scope/gate';
import { scopeCoverageGate } from '@hoshinotatsuya/project-scope/gate/jest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { type PgPolicy, pgTable, serial, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

type IsAny<T> = 0 extends 1 & T ? true : false;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

const scope = defineProjectScope({
  setting: 'app.project_id',
  column: 'project_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['items'],
  maintenanceRole: 'app_maintenance',
});
const items = pgTable('items', { id: serial('id').primaryKey(), projectId: uuid('project_id').notNull() }, () =>
  scopePgPolicies(scope),
).enableRLS();

type Policy = ReturnType<typeof scopePgPolicies>[number];
type WorkTransaction = Parameters<Parameters<typeof withScope<unknown, ReturnType<typeof drizzleOf>>>[3]>[0];
const drizzleOf = (pool: Pool) => drizzle({ client: pool });
type DatabaseTransaction = Parameters<Parameters<ReturnType<typeof drizzleOf>['transaction']>[0]>[0];

export type Checks = [
  Expect<Equal<IsAny<typeof withScope>, false>>,
  Expect<Equal<IsAny<typeof withCrossScope>, false>>,
  Expect<Equal<IsAny<typeof assertScopeReady>, false>>,
  Expect<Equal<IsAny<typeof scopePgPolicies>, false>>,
  Expect<Equal<IsAny<typeof evaluateScopeCoverage>, false>>,
  Expect<Equal<IsAny<typeof scopeCoverageGate>, false>>,
  Expect<Equal<IsAny<typeof ScopeNotReadyError>, false>>,
  Expect<Equal<IsAny<Policy>, false>>,
  Expect<Equal<Policy, PgPolicy>>,
  Expect<Equal<IsAny<WorkTransaction>, false>>,
  Expect<Equal<IsAny<typeof checkScopeCatalog>, false>>,
  Expect<Equal<IsAny<ScopeCheckReport>, false>>,
  // The work gets the transaction type of the consumer's OWN drizzle database, on either line.
  Expect<Equal<WorkTransaction, DatabaseTransaction>>,
];

export const run = async (pool: Pool): Promise<unknown[]> => {
  const db = drizzleOf(pool);
  await assertScopeReady(pool, scope, { timeoutMs: 1000 });
  const mine = await withScope(db, scope, '0a0a0a0a-0000-4000-8000-00000000000a', (tx) => tx.select().from(items));
  const all = await withCrossScope(db, scope, { reason: 'nightly cleanup of all projects' }, (tx) =>
    tx.delete(items).returning({ id: items.id }),
  );
  // @ts-expect-error: a number for a uuid scope is rejected by the types.
  await withScope(db, scope, 42, async () => 1);
  const report = evaluateScopeCoverage({ scope, schema: { items }, migrations: [] });
  const schema = schemaScopeViolations(scope, { items });
  // A pool client of node-postgres is a check session as it is, without an adapter.
  const client = await pool.connect();
  const session: ScopeCatalogSession = client;
  const checked = await checkScopeCatalog(session, readScopeConfig(JSON.stringify(scopeConfig(scope))));
  client.release();
  return [
    mine,
    all,
    report.violations,
    schema.violations,
    readMigrationFiles,
    scopePolicySql(scope),
    SCOPE_PROBLEM,
    checked.problems.length === 0 ? EXIT_CODE.ok : EXIT_CODE.findings,
  ];
};
