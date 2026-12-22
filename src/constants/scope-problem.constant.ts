import { deepFreeze } from '../deep-freeze';

/** Refusal reasons of `assertScopeReady`: each one is a separate way in which isolation does not work. */
export const SCOPE_PROBLEM = {
  /** A superuser bypasses RLS entirely, FORCE does not apply to it. */
  superuser: 'superuser',
  /** The BYPASSRLS attribute: policies are not applied. */
  bypassRls: 'bypass-rls',
  /**
   * A role (the current one or the login role) with REPLICATION, a member of a role with superuser rights,
   * BYPASSRLS, REPLICATION or of a built-in role of access to server files and programs
   * (`pg_execute_server_program`, `pg_read_server_files`,
   * `pg_write_server_files`), or able to execute functions that read server files
   * (`pg_read_binary_file`, `lo_import`…): a logical decoding slot,
   * `SET ROLE`, `COPY … FROM PROGRAM` or reading a table file remove isolation.
   */
  escalation: 'escalation',
  /** The session is open under the cross-scope access role. */
  maintenanceRole: 'maintenance-role',
  /** The application role is a member of the cross-scope access role. */
  memberOfMaintenanceRole: 'member-of-maintenance-role',
  /**
   * The scope or cross-scope reason parameter is set outside a transaction
   * (a session SET, ALTER ROLE/DATABASE … SET): a query "without context" would see
   * the scope, and the reason breaks every scope work.
   */
  contextOutsideTransaction: 'context-outside-transaction',
  tableMissing: 'table-missing',
  /** The scope column is missing or its type is not the declared one. */
  columnMismatch: 'column-mismatch',
  rlsDisabled: 'rls-disabled',
  /** RLS without FORCE: the table owner does not pass through it. */
  rlsNotForced: 'rls-not-forced',
  /** The role is the table owner without FORCE: there is no isolation for it right now. */
  ownerWithoutForce: 'owner-without-force',
  policyMissing: 'policy-missing',
  /** The scope policy exists, but it is not the right one: the expression, the command, the roles or the kind. */
  policyMismatch: 'policy-mismatch',
  /** Another permissive policy applies to the role: policies are combined with OR and widen access. */
  foreignPolicy: 'foreign-policy',
  /**
   * A table with the scope column (regular, partitioned, foreign) that is not in the scope list
   * and is not a partition/child of a listed table: its rows are not isolated.
   */
  unlistedTable: 'unlisted-table',
  /**
   * An inheritance ancestor of a scope table outside the protection: a query to it reads and
   * changes the rows of the children by its policies, TRUNCATE checks the privileges only
   * on it.
   */
  inheritanceAncestor: 'inheritance-ancestor',
  /** A materialized view over scope data: it has no RLS, REFRESH carries the rows past the policies. */
  materializedView: 'materialized-view',
  /** A view over scope data without `security_invoker = true`: the policies are applied to its owner. */
  viewNotInvoker: 'view-not-invoker',
  /** A rule (CREATE RULE) on scope data: the action runs with the rights of the rule table owner. */
  rewriteRule: 'rewrite-rule',
  /**
   * A foreign key to a scope table without a pair of scope columns (the key check and
   * cascades go past RLS — another scope changes and deletes rows, and an insert
   * answers whether another scope's row exists), or a cascade into a scope table from a SHARED
   * table that the session role can change.
   */
  foreignKeyAcrossScopes: 'foreign-key-across-scopes',
  /** The TRUNCATE privilege on a scope table: TRUNCATE does not pass the policies and erases all scopes. */
  truncatePrivilege: 'truncate-privilege',
  /** A scope column with a nondeterministic collation: `acme` and `ACME` are one scope for comparison. */
  nondeterministicCollation: 'nondeterministic-collation',
  /**
   * A SECURITY DEFINER function or procedure that the session can reach
   * (EXECUTE, a trigger on a table it changes, an event trigger), while the
   * owner gets past the scope policies: it bypasses them (a superuser, BYPASSRLS, a member of such a
   * role, the cross-scope access role or a member of it), or has a right of its own that the body uses (`DefinerCause`).
   */
  securityDefiner: 'security-definer',
  /**
   * A BEFORE trigger function that a foreign key action (ON DELETE CASCADE …) runs: the server switches to the table
   * owner and turns FORCE off for it, so the queries of the body do not pass the policies.
   */
  triggerInCascade: 'trigger-in-cascade',
  /**
   * A function that the session can reach sets the scope or reason
   * parameter in its definition (`CREATE FUNCTION … SET app.project_id = …`):
   * inside it queries see another scope, and the context check at the end of
   * the work does not see this.
   */
  routineSetsScope: 'routine-sets-scope',
  /**
   * A LEAKPROOF function outside `pg_catalog` that the session can call:
   * the planner applies its condition BEFORE the policies, on the rows of all scopes, and
   * everything it emits (an error, a notice) carries other scopes' values out.
   */
  leakproofFunction: 'leakproof-function',
  /**
   * A user mapping of a foreign server for the session role or PUBLIC:
   * a foreign table of this server reads data under the mapping role, not
   * under the session policies (including scope tables of the same database).
   */
  userMapping: 'user-mapping',
  /** The check could not be performed: "could not determine" is a refusal, not a skip. */
  undetermined: 'undetermined',
} as const;

deepFreeze(SCOPE_PROBLEM);
