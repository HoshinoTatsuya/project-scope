import type { ProjectScope } from '../types/project-scope.type';

/**
 * The policy condition of the cross-scope access role: the scope context is NOT set. The role
 * sees all rows only outside a scope work — inside `withScope` (the context is
 * set) its policy is false, and the regular isolation policy applies. Otherwise
 * `withScope` on the pool of the cross-scope access role would silently see and write all
 * scopes: permissive policies are combined with OR.
 */
export function maintenancePredicateSql(scope: ProjectScope): string {
  return `NULLIF(current_setting('${scope.setting}', true), '') IS NULL`;
}
