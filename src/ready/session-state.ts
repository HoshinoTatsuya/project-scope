import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { SessionState } from '../types/session-state.type';
import { factRows } from './fact-rows';

/** The backend, the transaction time and the roles of the session, in one statement. */
export async function sessionState(session: ScopeCatalogSession): Promise<SessionState> {
  const rows = await factRows<SessionState>(
    session,
    `SELECT pg_backend_pid() AS pid, now()::text AS at, current_user::text AS "currentUser",
            session_user::text AS "sessionUser", current_setting('server_version_num')::int AS "serverVersionNum"`,
    [],
    'q.pid',
  );
  const state = rows[0];
  if (
    rows.length !== 1 ||
    state === undefined ||
    typeof state.pid !== 'number' ||
    typeof state.at !== 'string'
  ) {
    throw new Error('the session state was not read as one row');
  }
  return state;
}
