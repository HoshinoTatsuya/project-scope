import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { SERVER_FILE_FUNCTIONS } from '../constants/server-file-functions.constant';
import { SERVER_FILE_ROLES } from '../constants/server-file-roles.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { RoleFacts } from '../types/role-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';
import { textArrayLiteral } from './text-array-literal';

/**
 * The session roles: a superuser and BYPASSRLS do not pass the policies; REPLICATION
 * reads the rows of all scopes with a logical decoding slot; a role that is a member
 * of such a role (of the cross-scope access role, of a built-in role of access to server files and
 * programs) removes isolation with one `SET ROLE` or
 * `COPY … FROM PROGRAM`; CREATEROLE on Postgres below 16 grants membership in
 * any role without superuser rights; EXECUTE on functions that read server files
 * (`SERVER_FILE_FUNCTIONS`) reads table files; SELECT on `pg_statistic` (`pg_read_all_data` has it) reads values of the
 * rows of all scopes from the planner statistics.
 *
 * BOTH roles are checked — `current_user` and `session_user`: a login under one role
 * with `ALTER ROLE login SET role = application` gives a session where queries go under
 * the application role, and `SET ROLE NONE` returns to the login role with all its
 * attributes.
 *
 * The cross-scope access role is judged too, though the session is not under it: with superuser rights or BYPASSRLS
 * its own policy means nothing, and `withScope` on its pool sees all scopes.
 *
 * The query runs in a transaction of the check itself, which sets neither parameter: a scope context seen there is
 * a session SET or `ALTER ROLE/DATABASE … SET`, and then a query "without
 * context" sees the scope.
 */
export async function roleProblems(
  session: ScopeCatalogSession,
  scope: ProjectScope,
): Promise<ScopeProblem[]> {
  const rows = await factRows<RoleFacts>(
    session,
    `SELECT r.rolname::text AS role, r.rolname = current_user AS current, r.rolname = session_user AS session,
            r.rolsuper AS superuser, r.rolbypassrls AS bypass, r.rolreplication AS replication,
            (r.rolcreaterole AND current_setting('server_version_num')::int < 160000) AS createrole,
            ARRAY(SELECT m.rolname::text FROM pg_roles m
                   WHERE m.oid <> r.oid
                     AND (m.rolsuper OR m.rolbypassrls OR m.rolreplication OR m.rolname = ANY($3::text[])
                          OR (m.rolcreaterole AND current_setting('server_version_num')::int < 160000))
                     AND m.oid IN (${reachableRolesSql('(VALUES (r.oid))')})
                   ORDER BY m.rolname) AS escalations,
            ARRAY(SELECT DISTINCT p.oid::regprocedure::text FROM pg_proc p
                   WHERE p.pronamespace = 'pg_catalog'::regnamespace AND p.proname = ANY($4::text[])
                     AND EXISTS (SELECT 1 FROM pg_roles x
                                  WHERE x.oid IN (${reachableRolesSql('(VALUES (r.oid))')})
                                    AND has_function_privilege(x.oid, p.oid, 'EXECUTE'))
                   ORDER BY 1) AS file_functions,
            EXISTS (SELECT 1 FROM pg_roles x
                     WHERE x.oid IN (${reachableRolesSql('(VALUES (r.oid))')})
                       AND has_table_privilege(x.oid, 'pg_catalog.pg_statistic', 'SELECT')) AS statistic,
            (SELECT m.oid IN (${reachableRolesSql('(VALUES (r.oid))')}) FROM pg_roles m WHERE m.rolname = $1) AS maintenance,
            current_setting($2, true) AS context, current_setting($5, true) AS reason
       FROM pg_roles r WHERE r.rolname IN (current_user, session_user)`,
    [
      scope.maintenanceRole,
      scope.setting,
      textArrayLiteral(SERVER_FILE_ROLES),
      textArrayLiteral(SERVER_FILE_FUNCTIONS),
      scope.reasonSetting,
    ],
    'q."current" DESC',
  );
  if (!rows.some((facts) => facts.current === true) || !rows.some((facts) => facts.session === true)) {
    return [
      { code: SCOPE_PROBLEM.undetermined, table: null, detail: 'the session role is not found in pg_roles' },
    ];
  }
  const problems: ScopeProblem[] = [];
  const add = (code: ScopeProblem['code'], detail: string, role?: string): void => {
    problems.push({ code, table: null, detail, ...(role === undefined ? {} : { role }) });
  };
  for (const facts of rows) {
    const about = (code: ScopeProblem['code'], detail: string): void => add(code, detail, facts.role);
    const who =
      facts.current === true
        ? `the role "${facts.role}"`
        : `the login role "${facts.role}" (session_user; SET ROLE NONE returns to it)`;
    if (facts.superuser !== false) {
      about(SCOPE_PROBLEM.superuser, `${who} is a superuser: RLS does not apply to it`);
    }
    if (facts.bypass !== false) {
      about(SCOPE_PROBLEM.bypassRls, `${who} with BYPASSRLS`);
    }
    // pg_has_role answers "yes" to any role for a superuser: memberships are noise next to the main reason.
    const memberships = facts.superuser === false;
    if (memberships && !Array.isArray(facts.escalations)) {
      about(SCOPE_PROBLEM.undetermined, `${who}: role memberships were not read`);
    } else if (memberships && facts.escalations.length > 0) {
      about(
        SCOPE_PROBLEM.escalation,
        `${who} is a member of ${facts.escalations.join(', ')} (superuser rights, BYPASSRLS, REPLICATION, CREATEROLE below Postgres 16 or access to server files and programs): isolation is removed with one command`,
      );
    }
    if (memberships && facts.createrole !== false) {
      about(
        SCOPE_PROBLEM.escalation,
        `${who} with CREATEROLE on Postgres below 16: grants itself membership in any role without superuser rights (including the cross-scope access role)`,
      );
    }
    if (memberships && facts.replication !== false) {
      about(
        SCOPE_PROBLEM.escalation,
        `${who} with REPLICATION: a logical decoding slot hands out the rows of all scopes`,
      );
    }
    if (memberships && !Array.isArray(facts.file_functions)) {
      about(SCOPE_PROBLEM.undetermined, `${who}: the privileges on file reading functions were not read`);
    } else if (memberships && facts.file_functions.length > 0) {
      about(
        SCOPE_PROBLEM.escalation,
        `${who} can execute ${facts.file_functions.join(', ')}: reading server files (including table files) past RLS`,
      );
    }
    if (memberships && facts.statistic !== false) {
      about(
        SCOPE_PROBLEM.escalation,
        `${who} can read pg_statistic (SELECT on it or membership in pg_read_all_data): it holds the most common values and the histogram bounds of every column, of all scopes; pg_stats hides them, the catalog does not`,
      );
    }
    if (memberships && scope.maintenanceRole !== null && facts.role === scope.maintenanceRole) {
      about(SCOPE_PROBLEM.maintenanceRole, `${who} is the cross-scope access role`);
    } else if (memberships && facts.maintenance === true) {
      about(
        SCOPE_PROBLEM.memberOfMaintenanceRole,
        `${who} is a member of the cross-scope access role "${scope.maintenanceRole}"`,
      );
    }
  }
  if (scope.maintenanceRole !== null && !rows.some((facts) => facts.role === scope.maintenanceRole)) {
    const [role] = await factRows<{ superuser: boolean; bypass: boolean }>(
      session,
      'SELECT r.rolsuper AS superuser, r.rolbypassrls AS bypass FROM pg_roles r WHERE r.rolname = $1',
      [scope.maintenanceRole],
      'q.superuser',
    );
    if (role !== undefined && (role.superuser !== false || role.bypass !== false)) {
      add(
        role.superuser !== false ? SCOPE_PROBLEM.superuser : SCOPE_PROBLEM.bypassRls,
        `the cross-scope access role "${scope.maintenanceRole}" ${role.superuser !== false ? 'is a superuser' : 'has BYPASSRLS'}: the policies do not apply to it, and withScope on its pool sees all scopes — ALTER ROLE … NOSUPERUSER NOBYPASSRLS`,
        scope.maintenanceRole,
      );
    }
  }
  const context = rows[0]?.context ?? null;
  if (context !== null && context !== '') {
    // The scope value does not get into the refusal: the refusal text goes to logs.
    add(
      SCOPE_PROBLEM.contextOutsideTransaction,
      `${scope.setting} is set outside a transaction (length ${context.length}): a query without context would see this scope`,
    );
  }
  const reason = rows[0]?.reason ?? null;
  if (reason !== null && reason !== '') {
    add(
      SCOPE_PROBLEM.contextOutsideTransaction,
      `${scope.reasonSetting} is set outside a transaction (a session SET, ALTER ROLE/DATABASE … SET; length ${reason.length}): every withScope work will refuse with ScopeConflictError, and an audit trigger would read the reason without cross-scope access`,
    );
  }
  return problems;
}
