/**
 * A subquery `SELECT oid` of the roles whose rights the roles
 * `users` can use (SQL: rows with one column — a role name or oid; by default
 * `current_user` and `session_user`): they inherit their rights or switch into them with
 * `SET ROLE`. Below Postgres 16 this is any membership (`MEMBER`). Since 16 a membership
 * can be without both (`GRANT … WITH INHERIT FALSE, SET FALSE`) — it gives neither
 * rights nor `SET ROLE` and does not count; a membership with ADMIN OPTION counts: with it
 * the role grants itself `SET` and switches into the role. CASE, not OR: the privilege type `SET` below
 * 16 is an error, and the order of evaluation must be guaranteed.
 *
 * One source for all access checks: privileges on relations, functions,
 * policies "for the role", memberships — so that they do not diverge in understanding
 * "the role is accessible".
 */
export function reachableRolesSql(users = '(VALUES (current_user), (session_user))'): string {
  return `SELECT r.oid FROM pg_roles r, ${users} AS u(member)
   WHERE CASE WHEN current_setting('server_version_num')::int < 160000
              THEN pg_has_role(u.member, r.oid, 'MEMBER')
              ELSE pg_has_role(u.member, r.oid, 'USAGE') OR pg_has_role(u.member, r.oid, 'SET')
                   OR EXISTS (SELECT 1 FROM pg_roles a
                               WHERE pg_has_role(u.member, a.oid, 'MEMBER WITH ADMIN OPTION')
                                 AND pg_has_role(a.oid, r.oid, 'MEMBER'))
         END`;
}
