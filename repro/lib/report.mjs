// Output and verdict of one repro script. A script exits non-zero when the BEFORE side no longer
// reproduces (the write-up would be stale) or when the AFTER side does not behave (a regression of the
// package): both turn the CI job red.
import { assertScopeReady, ScopeNotReadyError } from '@hoshinotatsuya/project-scope';

import { closeStand } from './stand.mjs';

let failures = 0;

export const title = (text) => console.log(`\n${text}\n`);
export const side = (label, text) => console.log(`${label.padEnd(7)} ${text}`);
export const line = (text) => console.log(`  ${text}`);

const verdict = (label, ok, what) => {
  if (!ok) {
    failures += 1;
    console.log(`  !! ${label}: ${what}`);
  }
};
export const expectBefore = (ok, what) => verdict('BEFORE did not reproduce', ok, what);
export const expectAfter = (ok, what) => verdict('AFTER failed', ok, what);

/** `ready`, or the sorted problem codes of `assertScopeReady`; any other failure is rethrown. */
export const readiness = async (pool, scope) => {
  try {
    await assertScopeReady(pool, scope);
    return 'ready';
  } catch (error) {
    if (error instanceof ScopeNotReadyError) {
      return [...new Set(error.problems.map((problem) => problem.code))].sort();
    }
    throw error;
  }
};
/** The text of the `ScopeNotReadyError` that `assertScopeReady` throws, or `null` when it answers ready. */
export const refusalMessage = async (pool, scope) => {
  try {
    await assertScopeReady(pool, scope);
    return null;
  } catch (error) {
    if (error instanceof ScopeNotReadyError) {
      return error.message;
    }
    throw error;
  }
};
export const describeReadiness = (result) =>
  result === 'ready' ? 'ready' : `refused [${result.join(', ')}]`;
export const refusedWith = (result, code) => Array.isArray(result) && result.includes(code);

/** `accepted`, or `refused (SQLSTATE)` / the error name of a failed statement. */
export const outcomeOf = async (promise) => {
  try {
    await promise;
    return 'accepted';
  } catch (error) {
    return `refused (${error.code ?? error.name})`;
  }
};

export const rowsText = (bodies) =>
  `${bodies.length} row${bodies.length === 1 ? '' : 's'}${bodies.length === 0 ? '' : `: ${bodies.join(', ')}`}`;

/** Closes the pools and exits with the verdict. */
export const finish = async () => {
  await closeStand();
  if (failures > 0) {
    console.log(`\nFAILED: ${failures} check(s) above`);
    process.exit(1);
  }
  console.log('\nOK: BEFORE reproduces, AFTER holds');
};

/** Runs a script body; an unexpected error is a failure, not a crash without a verdict. */
export const run = async (body) => {
  try {
    await body();
  } catch (error) {
    failures += 1;
    console.log(`  !! unexpected error: ${error instanceof Error ? error.stack : String(error)}`);
  }
  await finish();
};
