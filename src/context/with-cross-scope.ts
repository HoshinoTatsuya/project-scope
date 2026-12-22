import {
  type PoolDatabase,
  type TransactionHandle,
  type TransactionOf,
  transactionKeepingFailure,
} from '@hoshinotatsuya/pg-runtime';
import type { PoolClient } from 'pg';

import { CROSS_SCOPE_LIMITS } from '../constants/cross-scope-limits.constant';
import { CrossScopeRefusedError } from '../errors/cross-scope-refused.error';
import { ScopeConflictError } from '../errors/scope-conflict.error';
import { visibleLength } from '../scope/visible-length';
import type { CrossScopeReason } from '../types/cross-scope-reason.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeFrame } from '../types/scope-frame.type';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';
import { assertContextKept } from './assert-context-kept';
import { duringWork } from './during-work';
import { fencedWork } from './fenced-work';
import { ownTransactionOptions } from './own-transaction-options';
import { scopeAppSettings } from './scope-app-settings';
import { SCOPE_FRAMES } from './scope-frames';
import { sessionReset } from './session-reset';
import { settingsWith } from './settings-with';

/**
 * Cross-scope access to all scopes — for maintenance tasks (cleanup,
 * data migration, reports across all projects). Not a flag in a query: it is given
 * only by a SEPARATE role (the scope's `maintenanceRole`) with its own policy, and the database
 * must be opened under this role. The application role that called the function
 * gets a refusal BEFORE the work: its policy would see zero rows, and the task
 * would have "worked" silently on an empty set.
 *
 * The reason is required and goes into the transaction parameter `scope.reasonSetting` —
 * an audit trigger reads it with `current_setting(…, true)`. Inside a scope work
 * cross-scope access is a `ScopeConflictError`, and vice versa. By the end of the work the scope
 * context must stay empty, and the reason the same (`assertContextKept`);
 * the session values of both parameters are reset by pg-runtime (`scopeAppSettings`).
 *
 * The policy of the cross-scope access role lets all rows through only WITHOUT a scope
 * context: the same role in `withScope` sees one scope.
 */
export async function withCrossScope<
  T,
  Db extends PoolDatabase = PoolDatabase,
  Tx extends TransactionHandle = TransactionOf<Db>,
>(
  db: Db,
  scope: ProjectScope,
  why: CrossScopeReason,
  work: (tx: Tx, client: PoolClient) => Promise<T>,
  options: ScopeTransactionOptions = {},
): Promise<T> {
  const own = ownTransactionOptions('withCrossScope', options);
  const role = scope.maintenanceRole;
  if (role === null) {
    throw new CrossScopeRefusedError(
      `withCrossScope: the scope ${scope.setting} has no maintenanceRole — there is no cross-scope access`,
    );
  }
  const reason = typeof why?.reason === 'string' ? why.reason.trim() : '';
  // The lower bound is by VISIBLE characters (invisible ones and spaces in a row do not count),
  // the upper one by the parameter length. Control characters (except tabs and line
  // breaks) are a refusal: the reason is read by an audit trigger and shown to people.
  if (
    visibleLength(reason) < CROSS_SCOPE_LIMITS.MIN_REASON_LENGTH ||
    reason.length > CROSS_SCOPE_LIMITS.MAX_REASON_LENGTH ||
    /\p{Cc}/u.test(reason.replace(/[\t\n\r]/g, '')) ||
    /\p{Cs}/u.test(reason)
  ) {
    throw new CrossScopeRefusedError(
      `withCrossScope: the reason must be from ${CROSS_SCOPE_LIMITS.MIN_REASON_LENGTH} visible characters to ${CROSS_SCOPE_LIMITS.MAX_REASON_LENGTH} characters without control characters (NUL, ESC…) and lone UTF-16 surrogates`,
    );
  }
  const frames = (SCOPE_FRAMES.getStore() ?? []).filter((frame) => frame.active);
  if (frames.length > 0) {
    throw new ScopeConflictError(
      `withCrossScope inside the work of ${frames.map((frame) => (frame.value === null ? `cross-scope access (${frame.setting})` : frame.setting)).join(', ')}: cross-scope access does not nest`,
    );
  }
  const localSettings = settingsWith('withCrossScope', scope, own, scope.reasonSetting, reason);
  const frame: ScopeFrame = {
    pool: db.$client,
    setting: scope.setting,
    value: null,
    active: false,
    returned: false,
  };
  return SCOPE_FRAMES.run([frame], () =>
    transactionKeepingFailure<T, Db, Tx>(
      db,
      async (tx, client) => {
        const { rows } = await client.query<{ role: string; context: string | null }>(
          'SELECT current_user::text AS role, current_setting($1, true) AS context',
          [scope.setting],
        );
        if (rows[0]?.role !== role) {
          throw new CrossScopeRefusedError(
            `withCrossScope: the session is under the role "${rows[0]?.role ?? '?'}", but cross-scope access is only under "${role}"`,
          );
        }
        if ((rows[0]?.context ?? '') !== '') {
          throw new CrossScopeRefusedError(
            `withCrossScope: the context ${scope.setting} is already set in the session — a session SET was not removed`,
          );
        }
        return duringWork(frame, () =>
          fencedWork(
            client,
            () => work(tx, client),
            (query) => assertContextKept(query, scope, { value: null, reason }, true),
          ),
        );
      },
      {
        ...own,
        ...sessionReset('withCrossScope', own),
        localSettings,
        resetAppSettings: scopeAppSettings(scope, own),
      },
    ),
  );
}
