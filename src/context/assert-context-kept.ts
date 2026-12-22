import type { PoolClient } from 'pg';

import { SQL_STATE } from '../constants/sql-state.constant';
import { ScopeConflictError } from '../errors/scope-conflict.error';
import type { ExpectedContext } from '../types/expected-context.type';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * The end of the work, BEFORE COMMIT: the scope parameters are the ones the function set. A work
 * that changed the context (`set_config(…, true)` in a nested work survives the
 * RELEASE of a savepoint), set a cross-scope access reason (it is read by an
 * audit trigger) or a session `SET` of another scope gets
 * `ScopeConflictError` — and the transaction is rolled back together with its `SET`.
 *
 * The check does not touch the session values of both parameters: they are reset by
 * pg-runtime after the work, before COMMIT (`resetAppSettings` of the outermost
 * scope transaction, `scopeAppSettings`). Otherwise `set_config(…, false)` from the
 * work would stay on the pool connection, and the next owner of the connection (under
 * a transaction-mode pooler, a neighbour) "without context" would see this scope.
 *
 * `outermost`: the same message first sends `SET CONSTRAINTS ALL IMMEDIATE`, so deferred constraint triggers fire here,
 * under the scope of the work. Left to COMMIT they would run after the reset of the scope parameters: a trigger that
 * checks by reading would see zero rows and let anything through. A nested work leaves them to the outermost one.
 * No extra round trip: one text without bound parameters (the names are checked by `defineProjectScope`: letters,
 * digits, `_`, `$` and a dot).
 */
export async function assertContextKept(
  query: PoolClient['query'],
  scope: ProjectScope,
  expected: ExpectedContext,
  outermost: boolean,
): Promise<void> {
  let row: { context: string | null; reason: string | null } | undefined;
  try {
    const read = `SELECT current_setting('${scope.setting}', true) AS context, current_setting('${scope.reasonSetting}', true) AS reason`;
    const answer: unknown = await query(outermost ? `SET CONSTRAINTS ALL IMMEDIATE; ${read}` : read);
    // Two statements in one message are answered with an array of results.
    const last = (Array.isArray(answer) ? answer.at(-1) : answer) as
      | { rows?: { context: string | null; reason: string | null }[] }
      | undefined;
    row = last?.rows?.[0];
    if (row === undefined) {
      throw new Error(`the context ${scope.setting} was not read at the end of the work`);
    }
  } catch (error) {
    // The work caught a query error and returned success: COMMIT becomes a rollback, there is nothing to check.
    if ((error as { code?: unknown }).code === SQL_STATE.inFailedTransaction) {
      return;
    }
    throw error;
  }
  const context = row.context ?? '';
  const reason = row.reason ?? '';
  if (context !== (expected.value ?? '')) {
    throw new ScopeConflictError(
      `context ${scope.setting} changed inside a ${expected.value === null ? 'cross-scope access' : 'scope'} work: ` +
        'one transaction — one scope, a context change is rolled back',
    );
  }
  if (reason !== (expected.reason ?? '')) {
    throw new ScopeConflictError(
      `${scope.reasonSetting} set inside a ${expected.reason === null ? 'scope work: only withCrossScope sets a cross-scope access reason' : 'cross-scope access work: the reason was replaced'}`,
    );
  }
}
