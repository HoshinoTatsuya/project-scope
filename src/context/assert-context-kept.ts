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
 */
export async function assertContextKept(
  query: PoolClient['query'],
  scope: ProjectScope,
  expected: ExpectedContext,
): Promise<void> {
  let row: { context: string | null; reason: string | null } | undefined;
  try {
    const { rows } = await query<{ context: string | null; reason: string | null }>(
      'SELECT current_setting($1, true) AS context, current_setting($2, true) AS reason',
      [scope.setting, scope.reasonSetting],
    );
    row = rows[0];
  } catch (error) {
    // The work caught a query error and returned success: COMMIT becomes a rollback, there is nothing to check.
    if ((error as { code?: unknown }).code === SQL_STATE.inFailedTransaction) {
      return;
    }
    throw error;
  }
  const context = row?.context ?? '';
  const reason = row?.reason ?? '';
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
