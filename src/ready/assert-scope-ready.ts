import type { Pool, PoolClient } from 'pg';

import { SCOPE_READY_LIMITS } from '../constants/scope-ready-limits.constant';
import { ScopeNotReadyError } from '../errors/scope-not-ready.error';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import type { ScopeReadyOptions } from '../types/scope-ready-options.type';
import { collectProblems } from './collect-problems';
import { undeterminedProblem } from './undetermined-problem';

/**
 * The startup check: the scope isolation WORKS for the role of this pool. A refusal is a
 * `ScopeNotReadyError` with the list of ALL reasons (`SCOPE_PROBLEM`), not the first one:
 * - the session roles (`current_user` and `session_user`): not a superuser, without
 *   BYPASSRLS, not a member of a role with them, of the built-in roles of access to server files and
 *   programs and of the cross-scope access role; the context outside a transaction is empty;
 * - one pass over the catalog — everything that concerns the scope data
 *   (`catalogProblems`): the listed tables with partitions and children, tables with
 *   the scope column outside the list, views and materialized
 *   views over them, foreign keys, rules, the TRUNCATE privilege.
 * A query that did not run or did not fit into `timeoutMs` is the reason
 * `undetermined`: "could not check" is a refusal, not a skip.
 *
 * The pool is the one under whose role the application works (`db.$client`). Through a transaction-mode pooler the
 * settings of the session are those of the server connections the check got, not of every one the pooler holds.
 */
export async function assertScopeReady(
  pool: Pool,
  scope: ProjectScope,
  options: ScopeReadyOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? SCOPE_READY_LIMITS.DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > SCOPE_READY_LIMITS.MAX_TIMEOUT_MS) {
    throw new Error(
      `assertScopeReady: timeoutMs must be an integer number of milliseconds from 1 to ${SCOPE_READY_LIMITS.MAX_TIMEOUT_MS}, got ${String(timeoutMs)}`,
    );
  }
  // The check connections: at the ceiling they are destroyed rather than returned to the pool
  // in the middle of a query. One handed out by the pool after the ceiling too.
  //
  // While a connection is handed out, pg-pool does not keep its 'error' handler on it:
  // a termination by the server between queries (pg_terminate_backend, idle_session_timeout,
  // a restart) gave an unhandled 'error' — the process crashed at startup. Here
  // the handler stays for the whole checkout and remembers the termination; returning to the pool with it
  // destroys the connection instead of handing a broken one to the next caller.
  const held = new Map<PoolClient, { readonly onError: (error: Error) => void; broken?: Error }>();
  let expired = false;
  const acquire = async (from: Pool): Promise<PoolClient> => {
    const client = await from.connect();
    if (expired) {
      client.release(new Error('assertScopeReady: the check ceiling expired'));
      throw new Error('the check ceiling expired');
    }
    const entry: { readonly onError: (error: Error) => void; broken?: Error } = {
      onError: (error) => {
        entry.broken ??= error;
      },
    };
    client.on('error', entry.onError);
    held.set(client, entry);
    return client;
  };
  const release = (client: PoolClient, broken?: Error): void => {
    const entry = held.get(client);
    if (entry === undefined) {
      return;
    }
    held.delete(client);
    client.off('error', entry.onError);
    client.release(broken ?? entry.broken);
  };
  const checks = collectProblems(pool, scope, options, acquire, release, performance.now() + timeoutMs);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  let problems: ScopeProblem[] | null;
  try {
    problems = await Promise.race([checks, deadline]);
  } finally {
    clearTimeout(timer);
  }
  if (problems === null) {
    expired = true;
    checks.catch(() => undefined);
    for (const client of [...held.keys()]) {
      release(client, new Error('assertScopeReady: the check ceiling expired'));
    }
    problems = [
      undeterminedProblem(
        null,
        'check',
        new Error(`did not fit into ${timeoutMs} ms (a pool connection, a lock)`),
      ),
    ];
  }
  if (problems.length > 0) {
    throw new ScopeNotReadyError(problems);
  }
}
