/**
 * Checks through a real PgBouncer in transaction mode (`pnpm test:pgbouncer`:
 * scripts/with-pgbouncer.sh), twice: with one server connection, where the session state of one client goes to the next, and
 * with several (PG_POOLER_POOL_SIZE), where one client moves between them. Fewer than 300 tests, ≤2 workers; without
 * the pooler address the suite is skipped — and jest-assert-no-skipped fails the run.
 */

const several = Number(process.env.PG_POOLER_POOL_SIZE ?? '1') > 1;

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: [several ? '**/several-backends.pooler.spec.ts' : '**/pgbouncer.pooler.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
  testTimeout: 30_000,
};
