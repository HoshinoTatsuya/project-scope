import type { PoolClient } from 'pg';

import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';

/** A node-postgres pool client as the check session (`assertScopeReady`): one backend while it is held. */
export function poolClientSession(client: PoolClient): ScopeCatalogSession {
  return { query: (text, values) => client.query(text, [...values]) };
}
