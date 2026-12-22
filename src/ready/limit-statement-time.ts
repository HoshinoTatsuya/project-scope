import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';

/**
 * In the current transaction the server itself stops a statement at `deadline` (by `performance.now()`), or at the
 * session's own `statement_timeout` if that is sooner. Without it a query of an abandoned check went on: closing the
 * socket does not stop it, and a service restarting in a loop started one more every time.
 */
export async function limitStatementTime(session: ScopeCatalogSession, deadline: number): Promise<void> {
  const left = Math.max(1, Math.ceil(deadline - performance.now()));
  await session.query(
    `SELECT set_config('statement_timeout', CASE WHEN s.setting::int BETWEEN 1 AND $1::int THEN s.setting ELSE $1::text END, true)
       FROM pg_settings s WHERE s.name = 'statement_timeout'`,
    [String(left)],
  );
}
