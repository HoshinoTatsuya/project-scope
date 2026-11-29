import type { Pool, PoolClient } from 'pg';

import type { CanonicalPolicy } from '../types/canonical-policy.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import type { ScopeReadyOptions } from '../types/scope-ready-options.type';
import { canonicalPolicy } from './canonical-policy';
import { catalogProblems } from './catalog-problems';
import { ownerRightsProblems } from './owner-rights-problems';
import { roleProblems } from './role-problems';
import { undeterminedProblem } from './undetermined-problem';

/**
 * The check reasons on one pool connection (`acquire`/`release` come from
 * `assertScopeReady`, which holds the time ceiling): the session roles outside
 * a transaction, the policy reference, the pass over the catalog, the code with owner rights and
 * the user mappings (`ownerRightsProblems`). Each step that did not
 * run is `undetermined`, the other steps still go.
 */
export async function collectProblems(
  pool: Pool,
  scope: ProjectScope,
  options: ScopeReadyOptions,
  acquire: (from: Pool) => Promise<PoolClient>,
  release: (client: PoolClient, broken?: Error) => void,
): Promise<ScopeProblem[]> {
  const problems: ScopeProblem[] = [];
  let client: PoolClient;
  try {
    client = await acquire(pool);
  } catch (error) {
    return [undeterminedProblem(null, 'pool connection', error)];
  }
  let broken: Error | undefined;
  try {
    try {
      problems.push(...(await roleProblems(client, scope)));
    } catch (error) {
      problems.push(undeterminedProblem(null, 'role and session', error));
    }
    let canonical: CanonicalPolicy | undefined;
    let reference: PoolClient | undefined = client;
    // The same pool means the same connection: the second one would wait for the first to be released (a pool of one connection).
    if (options.canonicalFrom !== undefined && options.canonicalFrom !== pool) {
      try {
        reference = await acquire(options.canonicalFrom);
      } catch (error) {
        reference = undefined;
        problems.push(undeterminedProblem(null, 'canonicalFrom connection', error));
      }
    }
    if (reference !== undefined) {
      const built = await canonicalPolicy(reference, scope);
      if (built.canonical === undefined) {
        problems.push(
          undeterminedProblem(
            null,
            'policy reference (the TEMP privilege on the database and writing are needed; for a replica — canonicalFrom)',
            built.error,
          ),
        );
      }
      canonical = built.canonical;
      if (reference === client) {
        broken = built.broken;
      } else {
        release(reference, built.broken);
      }
    }
    if (broken === undefined) {
      try {
        problems.push(...(await catalogProblems(client, scope, canonical)));
      } catch (error) {
        problems.push(undeterminedProblem(null, 'catalog', error));
      }
      try {
        problems.push(...(await ownerRightsProblems(client, scope)));
      } catch (error) {
        problems.push(undeterminedProblem(null, 'functions with owner rights and user mappings', error));
      }
    } else {
      problems.push(undeterminedProblem(null, 'catalog', broken));
    }
  } finally {
    release(client, broken);
  }
  return problems;
}
