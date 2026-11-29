/**
 * Checks through a real PgBouncer in transaction mode (`pnpm test:pgbouncer`:
 * scripts/with-pgbouncer.sh). One file, fewer than 300 tests, ≤2 workers; without
 * the pooler address the suite is skipped — and jest-assert-no-skipped fails the run.
 */

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.pooler.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
  testTimeout: 30_000,
};
