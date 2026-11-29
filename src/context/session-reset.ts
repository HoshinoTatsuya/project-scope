import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';

/**
 * Cleanup of the connection after a scope transaction: the pg-runtime `resetSession`
 * (`DISCARD TEMP`, `CLOSE ALL`, `RESET ALL`…, then restoring the
 * baseline). A temporary table, a WITH HOLD cursor or a session parameter from the work of
 * scope A would otherwise go to the next owner of the connection — the work of
 * scope B.
 *
 * The package does not set `sessionBaseline`: by default (pg-runtime ≥ 0.7.0,
 * `connect`) the connection returns to the state in which it came into the first
 * transaction with cleanup — the parameters of `pool.on('connect')` stay; `defaults`
 * from the caller pass as is. Isolation is held by removing the work's state,
 * which is the same with both baselines; own parameters (`app.*`, including
 * the scope parameters) do not get into the baseline — Postgres does not show them.
 *
 * Without a pooler — always; `resetSession: false` is a refusal: turning off the cleanup means
 * handing the state of one scope to another. Under a transaction-mode pooler the cleanup
 * after COMMIT would go to someone else's server connection (pg-runtime refuses) —
 * there the session commands of the work are cut off by pg-runtime itself, and temporary tables
 * must be `ON COMMIT DROP` (the limitation is named in the README).
 */
export function sessionReset(
  caller: string,
  options: ScopeTransactionOptions,
): Pick<ScopeTransactionOptions, 'resetSession'> {
  if (options.transactionPooler === true) {
    return {};
  }
  // The types do not let `false` through; a call from JS or through a type cast is refused here.
  if ((options.resetSession as boolean | undefined) === false) {
    throw new Error(
      `${caller}: resetSession: false — the session state (temporary tables, cursors) of one scope's work would go to another`,
    );
  }
  return { resetSession: true };
}
