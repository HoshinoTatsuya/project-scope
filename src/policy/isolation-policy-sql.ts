import { quoteIdentifier } from '../scope/quote-identifier';
import { scopePredicateSql } from '../scope/scope-predicate-sql';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * The isolation policy of one table. `FOR ALL` and an explicit WITH CHECK: writing
 * another scope's value is a server refusal, not a row that the author will no longer
 * see. `TO PUBLIC` applies to any role: a role that "did not get" the policy
 * would see nothing rather than everything, but it could not work either.
 */
export function isolationPolicySql(scope: ProjectScope, quotedTable: string): string {
  const predicate = scopePredicateSql(scope);
  return (
    `CREATE POLICY ${quoteIdentifier(scope.policyName)} ON ${quotedTable} AS PERMISSIVE FOR ALL TO PUBLIC ` +
    `USING (${predicate}) WITH CHECK (${predicate})`
  );
}
