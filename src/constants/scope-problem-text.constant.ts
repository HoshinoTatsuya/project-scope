import { deepFreeze } from '../deep-freeze';
import type { ScopeProblemCode } from '../types/scope-problem-code.type';

/**
 * One line per finding code (`SCOPE_PROBLEM`): the rule descriptions of the SARIF report and of the
 * CLI help. The keys are the codes themselves; a spec derives the expected key set from
 * `SCOPE_PROBLEM`, so a new code without a text fails there, not in a consumer's report.
 */
export const SCOPE_PROBLEM_TEXT: Readonly<Record<ScopeProblemCode, string>> = {
  superuser:
    'The session role or the cross-scope access role is a superuser: row-level security does not apply to it',
  'bypass-rls': 'The session role or the cross-scope access role has BYPASSRLS: the policies are not applied',
  escalation:
    'The session role can remove isolation with one command (REPLICATION, membership in a privileged role, server file access, pg_statistic)',
  'maintenance-role': 'The session runs under the cross-scope access role',
  'member-of-maintenance-role': 'The application role is a member of the cross-scope access role',
  'context-outside-transaction':
    'The scope or reason setting is set outside a transaction: a query without context sees a scope',
  'table-missing': 'A listed table does not exist or is not a table',
  'column-mismatch': 'The scope column is missing or not of the declared type',
  'rls-disabled': 'Row-level security is off on a scope table',
  'rls-not-forced': 'RLS without FORCE: the table owner bypasses the policies',
  'owner-without-force': 'The session role owns the table and FORCE is off: no isolation for it',
  'policy-missing': 'The scope policy or the policy of the cross-scope access role is missing',
  'policy-mismatch':
    'The scope policy or the policy of the cross-scope access role differs from the expected one (expression, command, roles or kind)',
  'foreign-policy': 'Another permissive policy applies to the role and widens access through OR',
  'unlisted-table': 'A table with the scope column is not in the scope list: its rows are not isolated',
  'inheritance-ancestor': 'An inheritance ancestor of a scope table reads and changes the rows of all scopes',
  'materialized-view': 'A materialized view over scope data has no row-level security',
  'view-not-invoker': 'A view over scope data without security_invoker: the policies apply to its owner',
  'rewrite-rule': 'A rule on scope data runs with the rights of the table owner',
  'foreign-key-across-scopes': 'A foreign key or cascade crosses scopes past row-level security',
  'truncate-privilege': 'The session role can TRUNCATE a scope table: TRUNCATE erases all scopes',
  'nondeterministic-collation':
    'The scope column has a nondeterministic collation: different values compare equal',
  'security-definer': 'A reachable SECURITY DEFINER function runs as a role that gets past the policies',
  'trigger-in-cascade': 'A foreign key action runs a trigger function as the table owner, where FORCE is off',
  'routine-sets-scope': 'A reachable function sets the scope or reason setting in its definition',
  'leakproof-function': 'A LEAKPROOF function runs before the policies on the rows of all scopes',
  'user-mapping': 'A user mapping of a foreign server reads data past the session policies',
  undetermined: 'The check could not be performed: could not determine is a failure, not a pass',
};

deepFreeze(SCOPE_PROBLEM_TEXT);
