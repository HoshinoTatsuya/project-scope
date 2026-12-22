/**
 * A subquery `SELECT oid` of the roles whose rights the roles
 * `users` can use (SQL: rows with one column, a role oid; by default
 * `current_user` and `session_user`): they inherit their rights or switch into them with
 * `SET ROLE`. Below Postgres 16 this is any membership (`MEMBER`). Since 16 a membership
 * can be without both (`GRANT … WITH INHERIT FALSE, SET FALSE`) — it gives neither
 * rights nor `SET ROLE` and does not count; a membership with ADMIN OPTION counts: with it
 * the role grants itself `SET` and switches into the role. The two options also combine: `SET ROLE ops`, where
 * `ops` INHERITS the rights of a third role without `SET`, gives the rights of that third role; neither `USAGE` nor
 * `SET` of the first role shows it, so the rights are taken for every role it can switch into (itself included).
 *
 * First the few roles it can switch into (`via`), then what they have: the cost is linear in the number of roles, and
 * a cluster may have thousands. A superuser may switch into every role, but all their rights are already its own.
 * CASE, not AND: the privilege type `SET` below 16 is an error, and the order of evaluation must be guaranteed.
 *
 * One source for all access checks: privileges on relations, functions,
 * policies "for the role", memberships — so that they do not diverge in understanding
 * "the role is accessible".
 */
export function reachableRolesSql(
  users = '(SELECT oid FROM pg_roles WHERE rolname IN (current_user, session_user))',
): string {
  return `WITH via AS MATERIALIZED (
       SELECT s.oid, 'USAGE' AS privilege FROM ${users} AS u(member) JOIN pg_roles own ON own.oid = u.member, pg_roles s
        WHERE CASE WHEN s.oid = own.oid THEN true
                   WHEN own.rolsuper OR current_setting('server_version_num')::int < 160000 THEN false
                   ELSE pg_has_role(own.oid, s.oid, 'SET') END
       UNION ALL
       SELECT s.oid, 'MEMBER' FROM ${users} AS u(member) JOIN pg_roles own ON own.oid = u.member, pg_roles s
        WHERE CASE WHEN current_setting('server_version_num')::int < 160000 THEN s.oid = own.oid
                   WHEN own.rolsuper THEN false
                   ELSE pg_has_role(own.oid, s.oid, 'MEMBER WITH ADMIN OPTION') END
     )
     SELECT DISTINCT r.oid FROM via JOIN pg_roles r ON pg_has_role(via.oid, r.oid, via.privilege)`;
}
