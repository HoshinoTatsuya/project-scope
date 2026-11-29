/**
 * The full suite runs ONLY through `pnpm test` (jest-groups: groups of
 * ≤300 tests, ≤2 workers, sequentially). A direct `jest` is for one or two
 * files, and also with --maxWorkers=2.
 */

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.spec.ts'],
  // The stand suites have their own configurations: the replica (`pnpm test:replica`) and PgBouncer (`pnpm test:pgbouncer`).
  testPathIgnorePatterns: ['/node_modules/', '\\.replica\\.spec\\.ts$', '\\.pooler\\.spec\\.ts$'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
  // An explicit ceiling for each test and hook: a spec waiting for a lock or with
  // a hung connection fails as a test instead of holding the shared queue of runs.
  testTimeout: 15_000,
  clearMocks: true,
  restoreMocks: true,
};
