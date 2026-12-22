import type { Pool, PoolClient } from 'pg';

import type { ProjectScope } from '../types/project-scope.type';
import type { ReferenceSource } from '../types/reference-source.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import type { ScopeReadyOptions } from '../types/scope-ready-options.type';
import { poolClientSession } from './pool-client-session';
import { sessionProblems } from './session-problems';
import { undeterminedProblem } from './undetermined-problem';

/**
 * The pool front door of the check: one pool connection (`acquire`/`release` come from
 * `assertScopeReady`, which holds the time ceiling) is the session of `sessionProblems`, the same
 * implementation that `checkScopeCatalog` runs over any driver. The policy reference comes from
 * `canonicalFrom` when it is another pool.
 */
export async function collectProblems(
  pool: Pool,
  scope: ProjectScope,
  options: ScopeReadyOptions,
  acquire: (from: Pool) => Promise<PoolClient>,
  release: (client: PoolClient, broken?: Error) => void,
  deadline: number,
): Promise<ScopeProblem[]> {
  let client: PoolClient;
  try {
    client = await acquire(pool);
  } catch (error) {
    return [undeterminedProblem(null, 'pool connection', error)];
  }
  const from = options.canonicalFrom;
  // The same pool means the same connection: the second one would wait for the first to be released (a pool of one connection).
  const reference: ReferenceSource | undefined =
    from === undefined || from === pool
      ? undefined
      : {
          label: 'canonicalFrom',
          open: async () => {
            const held = await acquire(from);
            return { session: poolClientSession(held), release: (broken) => release(held, broken) };
          },
        };
  let broken: Error | undefined;
  try {
    const result = await sessionProblems(poolClientSession(client), scope, reference, 'canonicalFrom', {
      deadline,
      single: true,
    });
    broken = result.broken;
    return result.problems;
  } finally {
    release(client, broken);
  }
}
