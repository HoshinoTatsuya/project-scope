import type { ProjectScope } from '../types/project-scope.type';
import { quoteIdentifier } from './quote-identifier';

/**
 * The policy condition: the column equals the value of the transaction context.
 *
 * An unset context is NULL, not an empty string: `current_setting(…, true)`
 * returns NULL while the parameter has not appeared in the session, and `''` after the
 * transaction with it ended. `NULLIF(…, '')` reduces both to NULL, and a comparison
 * with NULL is not true for any row — zero rows on reads and a
 * WITH CHECK refusal on writes. Without NULLIF an empty string would match a row
 * whose column (text) is empty, and for a uuid column it would give a cast error
 * instead of "no rows". The "not set" sentinel — NULL — equals no value.
 *
 * `current_setting` is STABLE: the expression is computed once per query, and
 * the index on the scope column works (the measurement is in the README).
 */
export function scopePredicateSql(scope: ProjectScope): string {
  return `${quoteIdentifier(scope.column)} = NULLIF(current_setting('${scope.setting}', true), '')::${scope.columnType}`;
}
