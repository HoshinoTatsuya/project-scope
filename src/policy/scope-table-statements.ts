import { quoteIdentifier } from '../scope/quote-identifier';
import type { ProjectScope } from '../types/project-scope.type';
import { isolationPolicySql } from './isolation-policy-sql';
import { maintenancePolicySql } from './maintenance-policy-sql';

/**
 * The protection statements of one table: RLS, FORCE (otherwise the table owner does not
 * pass it — and the application role is often the owner), the isolation policy,
 * the policy of the cross-scope access role (if set) and the TRUNCATE revocation.
 *
 * TRUNCATE does not pass policies: a `TRUNCATE` in the work of one scope would erase all of them.
 * The privilege is revoked from PUBLIC and from the role that runs the migration (usually the table
 * owner: an owner can revoke its own privilege). The other roles with
 * GRANT ALL are caught by `assertScopeReady` (`truncate-privilege`).
 */
export function scopeTableStatements(scope: ProjectScope, table: string): string[] {
  const quoted = quoteIdentifier(table);
  const statements = [
    `ALTER TABLE ${quoted} ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE ${quoted} FORCE ROW LEVEL SECURITY`,
    isolationPolicySql(scope, quoted),
  ];
  if (scope.maintenanceRole !== null) {
    statements.push(maintenancePolicySql(scope, quoted, quoteIdentifier(scope.maintenanceRole)));
  }
  statements.push(`REVOKE TRUNCATE ON ${quoted} FROM PUBLIC, CURRENT_USER`);
  return statements;
}
