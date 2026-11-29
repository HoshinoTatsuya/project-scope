import type { Pool } from 'pg';

import { ScopeNotReadyError } from '../errors/scope-not-ready.error';
import { assertScopeReady } from '../ready/assert-scope-ready';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeReadyOptions } from '../types/scope-ready-options.type';

/**
 * The answer of `assertScopeReady`: `'ready'` means the check FINISHED with success; otherwise
 * the reasons as pairs [code, table], in order. A refusal with an empty list is by
 * itself an error: "refused without naming reasons" must not read as "ready".
 */
export const problemsOf = async (
  pool: Pool,
  scope: ProjectScope,
  options?: ScopeReadyOptions,
): Promise<'ready' | [string, string | null][]> => {
  try {
    await assertScopeReady(pool, scope, options);
    return 'ready';
  } catch (error) {
    if (!(error instanceof ScopeNotReadyError)) {
      throw error;
    }
    if (error.problems.length === 0) {
      throw new Error('ScopeNotReadyError without reasons');
    }
    return error.problems.map((problem): [string, string | null] => [problem.code, problem.table]).sort();
  }
};
