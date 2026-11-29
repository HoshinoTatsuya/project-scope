import { maintenancePredicateSql } from '../scope/maintenance-predicate-sql';
import { quoteIdentifier } from '../scope/quote-identifier';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * The policy of the cross-scope access role on one table: all rows — only without
 * a scope context (see `maintenancePredicateSql`). `quotedRoles` is the role in
 * quotes (the reference on the server is built with `PUBLIC`: the expressions are compared, and
 * the roles separately).
 */
export function maintenancePolicySql(scope: ProjectScope, quotedTable: string, quotedRoles: string): string {
  const predicate = maintenancePredicateSql(scope);
  return (
    `CREATE POLICY ${quoteIdentifier(scope.maintenancePolicyName)} ON ${quotedTable} AS PERMISSIVE FOR ALL TO ${quotedRoles} ` +
    `USING (${predicate}) WITH CHECK (${predicate})`
  );
}
