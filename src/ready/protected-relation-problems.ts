import { SCOPE_COLUMN_REGTYPE } from '../constants/scope-column-regtype.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import type { CanonicalPolicy } from '../types/canonical-policy.type';
import type { PolicyFacts } from '../types/policy-facts.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { RelationFacts } from '../types/relation-facts.type';
import type { ScopeProblem } from '../types/scope-problem.type';

/**
 * The reasons of a listed table, its partition or child: a table (not a view),
 * the scope column of the declared type and with a deterministic collation, RLS and
 * FORCE, the isolation policy equals the reference, the cross-scope access policy (when the scope has a
 * `maintenanceRole`; without it a `withCrossScope` work would see zero rows and "succeed") too and only for its role,
 * there are no other permissive policies for the
 * session role (except those that open nothing: `USING (false)`,
 * `WITH CHECK (false)`), the session role has no TRUNCATE privilege.
 *
 * `canonical` is undefined if the reference could not be built (that is already an
 * `undetermined` refusal): then the expressions are not compared, the rest is checked.
 */
export function protectedRelationProblems(
  scope: ProjectScope,
  label: string,
  facts: RelationFacts,
  policies: readonly PolicyFacts[],
  canonical: CanonicalPolicy | undefined,
): ScopeProblem[] {
  const problems: ScopeProblem[] = [];
  const add = (code: ScopeProblem['code'], detail: string): void => {
    problems.push({ code, table: label, detail });
  };
  if (facts.kind !== 'r' && facts.kind !== 'p') {
    add(SCOPE_PROBLEM.tableMissing, `this is not a table (relkind ${facts.kind}): RLS does not apply to it`);
    return problems;
  }
  if (facts.column_type !== SCOPE_COLUMN_REGTYPE[scope.columnType]) {
    add(
      SCOPE_PROBLEM.columnMismatch,
      facts.column_type === null
        ? `no column ${scope.column}`
        : `the column ${scope.column} is of type ${facts.column_type}, ${scope.columnType} is declared`,
    );
  }
  if (facts.deterministic === false) {
    add(
      SCOPE_PROBLEM.nondeterministicCollation,
      `the column ${scope.column} has a nondeterministic collation: values that differ for the application are equal for the policy`,
    );
  }
  if (facts.rls !== true) {
    add(SCOPE_PROBLEM.rlsDisabled, 'ROW LEVEL SECURITY is off');
  } else if (facts.forced !== true) {
    add(
      facts.owned === true ? SCOPE_PROBLEM.ownerWithoutForce : SCOPE_PROBLEM.rlsNotForced,
      facts.owned === true
        ? 'the session role is the table owner, and there is no FORCE ROW LEVEL SECURITY: the policies do not apply to it'
        : 'no FORCE ROW LEVEL SECURITY: the table owner does not pass the policies',
    );
  }
  const expression = (
    policy: PolicyFacts,
    qual: string | undefined,
    withCheck: string | undefined,
  ): string[] => [
    ...(qual === undefined || policy.qual === qual ? [] : [`USING ${String(policy.qual)} ≠ ${qual}`]),
    ...(withCheck === undefined || policy.with_check === withCheck
      ? []
      : [`WITH CHECK ${String(policy.with_check)} ≠ ${withCheck}`]),
  ];
  const shape = (policy: PolicyFacts): string[] => [
    ...(policy.permissive === true ? [] : ['not PERMISSIVE']),
    ...(policy.command === '*' ? [] : [`the command ${policy.command}, not ALL`]),
  ];
  const own = policies.find((policy) => policy.name === scope.policyName);
  if (own !== undefined) {
    const differences = [
      ...shape(own),
      ...(own.applies === true ? [] : ['does not apply to the session role']),
      ...expression(own, canonical?.qual, canonical?.withCheck),
    ];
    if (differences.length > 0) {
      add(SCOPE_PROBLEM.policyMismatch, `${scope.policyName}: ${differences.join('; ')}`);
    }
  }
  const maintenance =
    scope.maintenanceRole === null
      ? undefined
      : policies.find((policy) => policy.name === scope.maintenancePolicyName);
  const missing = [
    ...(own === undefined ? [scope.policyName] : []),
    ...(scope.maintenanceRole !== null && maintenance === undefined ? [scope.maintenancePolicyName] : []),
  ];
  if (missing.length > 0) {
    add(
      SCOPE_PROBLEM.policyMissing,
      `no policy ${missing.join(', ')}${
        missing.includes(scope.maintenancePolicyName)
          ? `: the works of withCrossScope would see zero rows here and report success (${
              own === undefined
                ? 'add both with scopePolicySql(scope)'
                : "add it with scopePolicySql(scope, { policies: 'maintenance' }), CLI: policies --maintenance-only"
            }, or remove maintenanceRole from the scope)`
          : ''
      }`,
    );
  }
  if (maintenance !== undefined) {
    const differences = [
      ...shape(maintenance),
      ...(maintenance.roles.length === 1 && maintenance.roles[0] === scope.maintenanceRole
        ? []
        : [`the roles ${maintenance.roles.join(', ')}, not only "${scope.maintenanceRole}"`]),
      ...expression(maintenance, canonical?.maintenanceQual, canonical?.maintenanceWithCheck),
    ];
    if (differences.length > 0) {
      add(SCOPE_PROBLEM.policyMismatch, `${scope.maintenancePolicyName}: ${differences.join('; ')}`);
    }
  }
  // A permissive policy whose both expressions are false (or one is false and the other is absent) adds nothing to OR.
  const grantsNothing = (policy: PolicyFacts): boolean =>
    (policy.qual !== null || policy.with_check !== null) &&
    (policy.qual === null || policy.qual === 'false') &&
    (policy.with_check === null || policy.with_check === 'false');
  for (const policy of policies) {
    if (
      policy !== own &&
      policy !== maintenance &&
      policy.permissive !== false &&
      policy.applies !== false &&
      !grantsNothing(policy)
    ) {
      add(
        SCOPE_PROBLEM.foreignPolicy,
        `the permissive policy ${policy.name} (USING ${String(policy.qual)}) applies to the role and widens access through OR`,
      );
    }
  }
  if (facts.truncate !== false) {
    add(
      SCOPE_PROBLEM.truncatePrivilege,
      'the session role has the TRUNCATE privilege: TRUNCATE does not pass policies and erases the rows of all scopes (REVOKE TRUNCATE)',
    );
  }
  return problems;
}
