import type { CheckLease } from '../types/check-lease.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { limitStatementTime } from './limit-statement-time';

/**
 * One step of the check in a transaction of its own, read-only and rolled back:
 * - behind a transaction-mode pooler all its statements run on one server connection;
 * - the server stops a statement when the time of the check is over (`limitStatementTime`);
 * - an error ends this step only, the next one starts clean.
 */
export async function checkStep<T>(
  session: ScopeCatalogSession,
  lease: CheckLease,
  work: () => Promise<T>,
): Promise<T> {
  try {
    await session.query('BEGIN READ ONLY', []);
    await limitStatementTime(session, lease.deadline);
    return await work();
  } finally {
    await session.query('ROLLBACK', []).catch((error: unknown) => {
      lease.broken ??= error instanceof Error ? error : new Error(String(error));
    });
  }
}
