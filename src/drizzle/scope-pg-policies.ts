import { sql } from 'drizzle-orm';
import { type PgPolicy, pgPolicy } from 'drizzle-orm/pg-core';

import { maintenancePredicateSql } from '../scope/maintenance-predicate-sql';
import { scopePredicateSql } from '../scope/scope-predicate-sql';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * The same policies as `scopePolicySql`, as drizzle objects for the third
 * argument of `pgTable` (together with `.enableRLS()`): drizzle-kit generates
 * `CREATE POLICY` and `ENABLE ROW LEVEL SECURITY`.
 *
 * drizzle-kit does not generate FORCE and the TRUNCATE revocation — they are added to the same
 * migration by hand (`ALTER TABLE … FORCE ROW LEVEL SECURITY`, `REVOKE TRUNCATE
 * ON … FROM PUBLIC, CURRENT_USER`), otherwise the table owner does not pass the policies
 * and TRUNCATE erases all scopes. A missing FORCE is caught by the gate and `assertScopeReady`,
 * the TRUNCATE privilege by `assertScopeReady`.
 */
export function scopePgPolicies(scope: ProjectScope): PgPolicy[] {
  const predicate = sql.raw(scopePredicateSql(scope));
  const policies = [
    pgPolicy(scope.policyName, {
      as: 'permissive',
      for: 'all',
      to: 'public',
      using: predicate,
      withCheck: predicate,
    }),
  ];
  if (scope.maintenanceRole !== null) {
    policies.push(
      pgPolicy(scope.maintenancePolicyName, {
        as: 'permissive',
        for: 'all',
        to: scope.maintenanceRole,
        using: sql.raw(maintenancePredicateSql(scope)),
        withCheck: sql.raw(maintenancePredicateSql(scope)),
      }),
    );
  }
  return policies;
}
