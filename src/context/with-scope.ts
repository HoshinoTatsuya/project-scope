import {
  CLIENT_MISUSE,
  NESTED_TRANSACTION,
  type PoolDatabase,
  TransactionClientMisuseError,
  type TransactionHandle,
  type TransactionOf,
  transactionKeepingFailure,
} from '@hoshinotatsuya/pg-runtime';
import type { PoolClient } from 'pg';

import { ScopeConflictError } from '../errors/scope-conflict.error';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeColumnType } from '../types/scope-column-type.type';
import type { ScopeFrame } from '../types/scope-frame.type';
import type { ScopeId } from '../types/scope-id.type';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';
import { assertContextKept } from './assert-context-kept';
import { duringWork } from './during-work';
import { fencedWork } from './fenced-work';
import { ownTransactionOptions } from './own-transaction-options';
import { scopeAppSettings } from './scope-app-settings';
import { SCOPE_FRAMES } from './scope-frames';
import { scopeIdText } from './scope-id-text';
import { sessionReset } from './session-reset';
import { settingsWith } from './settings-with';

/**
 * A work in a transaction that carries the scope value: the RLS policies of the scope tables
 * let only its rows through — and a query in which `WHERE project_id` is forgotten
 * will not see and will not write other scopes' rows.
 *
 * The value is set for the TRANSACTION (`set_config(…, true)` = `SET LOCAL`, with the same
 * query as the pg-runtime timeouts): a session `SET` would stay on the
 * pool connection and go to the next owner, and under a
 * transaction-mode pooler to someone else's client.
 *
 * A nested call: the same scope on the same pool is a savepoint in the outer
 * transaction; the same scope on ANOTHER pool is its own transaction on its own
 * connection; ANOTHER value of the same scope (on any pool), another scope on
 * the same pool or a call inside cross-scope access is a `ScopeConflictError`.
 *
 * By the end of the work (before COMMIT) the context must stay the same, and a cross-scope
 * access reason must not exist (`assertContextKept`); the session values of both
 * parameters are reset by pg-runtime (`scopeAppSettings`). Queries deferred by the
 * work after it returned are refused (`fencedWork`), and deferred constraint triggers fire then, under the scope of the
 * work. After the transaction
 * the connection is cleaned entirely (the pg-runtime `resetSession`: temporary tables,
 * WITH HOLD cursors, session parameters) — except under a transaction-mode pooler, where
 * there is nothing to clean and it is not possible (see `sessionReset`).
 *
 * That the scope value belongs to the user of the request is checked by the caller:
 * RLS separates scopes from each other, but does not know who asks for them. Scope
 * values do not get into refusal texts: they go to logs.
 */
export async function withScope<
  T,
  Db extends PoolDatabase = PoolDatabase,
  Tx extends TransactionHandle = TransactionOf<Db>,
  C extends ScopeColumnType = ScopeColumnType,
>(
  db: Db,
  scope: ProjectScope<C>,
  scopeId: ScopeId<C>,
  work: (tx: Tx, client: PoolClient) => Promise<T>,
  options: ScopeTransactionOptions = {},
): Promise<T> {
  const own = ownTransactionOptions('withScope', options);
  const value = scopeIdText(scope, scopeId);
  const expected = { value, reason: null };
  const pool = db.$client;
  const frames = (SCOPE_FRAMES.getStore() ?? []).filter((frame) => frame.active);
  const conflicting = frames.find(
    (frame) => frame.value === null || (frame.setting === scope.setting && frame.value !== value),
  );
  if (conflicting !== undefined) {
    throw new ScopeConflictError(
      conflicting.value === null
        ? `withScope inside cross-scope access ${conflicting.setting}: a scope and cross-scope access do not mix`
        : `withScope(${scope.setting}) with another value inside the work ${conflicting.setting}: one call chain — one scope`,
    );
  }
  const outer = frames.find((frame) => frame.pool === pool);
  if (outer !== undefined) {
    if (outer.setting !== scope.setting) {
      throw new ScopeConflictError(
        `withScope(${scope.setting}) inside a transaction of the scope ${outer.setting} on the same pool: two scopes in one transaction`,
      );
    }
    if (outer.returned) {
      // Started by the outer work and not awaited: deferred triggers may be running, COMMIT is next.
      throw new TransactionClientMisuseError(CLIENT_MISUSE.afterEnd);
    }
    // The same scope on the same pool: the value is already set in the outer transaction.
    // The ban on changing the role and the scope parameters applies here too: `set_config(…, true)`
    // of a savepoint survives RELEASE, and a role changed by a nested work
    // would stay until the end of the outer one. Right now pg-runtime also rejects localSettings under a savepoint,
    // but the ban of this function must not rest on it.
    settingsWith('withScope', scope, own, scope.setting, value);
    // No fence here (see `fencedWork`): pg-runtime itself refuses queries that outlive a nested work.
    const nested = async (tx: Tx, client: PoolClient): Promise<T> => {
      const result = await work(tx, client);
      await assertContextKept(client.query.bind(client) as PoolClient['query'], scope, expected, false);
      return result;
    };
    return transactionKeepingFailure<T, Db, Tx>(db, nested, {
      ...own,
      nested: NESTED_TRANSACTION.savepoint,
    });
  }
  const localSettings = settingsWith('withScope', scope, own, scope.setting, value);
  const frame: ScopeFrame = { pool, setting: scope.setting, value, active: false, returned: false };
  return SCOPE_FRAMES.run([...frames, frame], () =>
    transactionKeepingFailure<T, Db, Tx>(
      db,
      (tx, client) =>
        duringWork(frame, () =>
          fencedWork(
            client,
            () => work(tx, client),
            (query) => {
              frame.returned = true;
              return assertContextKept(query, scope, expected, true);
            },
          ),
        ),
      {
        ...own,
        ...sessionReset('withScope', own),
        localSettings,
        resetAppSettings: scopeAppSettings(scope, own),
      },
    ),
  );
}
