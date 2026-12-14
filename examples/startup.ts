import { assertScopeReady, type ScopeReadyOptions } from '@hoshinotatsuya/project-scope';
import type { Pool } from 'pg';
import { projectScope } from './scope';

// `pool` is the pool whose role the application works under (`db.$client`). A replica in recovery cannot
// build the policy reference itself: build it on the primary of the same database.
export const startup = async (pool: Pool, replicaPool: Pool, primaryPool: Pool): Promise<void> => {
  await assertScopeReady(pool, projectScope);
  const replicaOptions: ScopeReadyOptions = { canonicalFrom: primaryPool, timeoutMs: 10_000 };
  await assertScopeReady(replicaPool, projectScope, replicaOptions);
};
