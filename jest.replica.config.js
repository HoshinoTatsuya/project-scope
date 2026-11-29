/**
 * Checks on a hot standby (`pnpm test:replica`: scripts/with-replica.sh
 * starts the primary server and a streaming replica). One file, fewer than 300
 * tests, ≤2 workers; without the replica address the suite is skipped — and
 * jest-assert-no-skipped fails the run.
 */

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.replica.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
  testTimeout: 30_000,
};
