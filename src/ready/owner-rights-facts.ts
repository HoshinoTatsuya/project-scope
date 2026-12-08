import type { OwnerRightsFacts } from '../types/owner-rights-facts.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';

/**
 * Code and access that run NOT with the session's rights and that the session can reach:
 * - functions and procedures outside `pg_catalog` and `information_schema` that the session
 *   role can execute (EXECUTE), that fire as a trigger on a
 *   relation it changes, or as an event trigger (EXECUTE for a
 *   trigger is checked at CREATE TRIGGER, not at firing):
 *   - SECURITY DEFINER, if the owner bypasses the scope policies —
 *     a superuser, BYPASSRLS, a member of a role with them, the cross-scope access role
 *     or a member of it (without context its policy lets all rows through);
 *   - with the scope or reason parameter in the definition (`SET app.project_id`);
 *   - LEAKPROOF: the planner evaluates its condition before the policies;
 * - user mappings of foreign servers for the session role and PUBLIC.
 *
 * Extension functions with owner rights (`dblink_connect_u`) do not have EXECUTE for
 * PUBLIC and do not get here until they are granted.
 */
export async function ownerRightsFacts(
  session: ScopeCatalogSession,
  scope: ProjectScope,
): Promise<OwnerRightsFacts[]> {
  return factRows<OwnerRightsFacts>(
    session,
    `WITH reachable AS (${reachableRolesSql()}),
     modifiable AS (
       SELECT c.oid FROM pg_class c
        WHERE EXISTS (SELECT 1 FROM reachable x
                       WHERE has_table_privilege(x.oid, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
                          OR has_any_column_privilege(x.oid, c.oid, 'INSERT,UPDATE'))
     ),
     candidates AS (
       SELECT p.oid FROM pg_proc p
        WHERE p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
     ),
     reached AS (
       SELECT p.oid, 'execute'::text AS how FROM candidates p
        WHERE EXISTS (SELECT 1 FROM reachable x WHERE has_function_privilege(x.oid, p.oid, 'EXECUTE'))
       UNION
       SELECT t.tgfoid, 'trigger' FROM pg_trigger t
        WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND t.tgrelid IN (SELECT oid FROM modifiable)
          AND t.tgfoid IN (SELECT oid FROM candidates)
       UNION
       SELECT e.evtfoid, 'event-trigger' FROM pg_event_trigger e
        WHERE e.evtenabled <> 'D' AND e.evtfoid IN (SELECT oid FROM candidates)
     ),
     judged AS (
       SELECT p.oid, p.prosecdef
                AND (o.rolsuper OR o.rolbypassrls
                     OR EXISTS (SELECT 1 FROM pg_roles m
                                 WHERE m.oid <> o.oid AND (m.rolsuper OR m.rolbypassrls)
                                   AND pg_has_role(o.oid, m.oid, 'MEMBER'))
                     OR EXISTS (SELECT 1 FROM pg_roles m
                                 WHERE m.rolname = $1 AND pg_has_role(o.oid, m.oid, 'MEMBER'))) AS definer,
              EXISTS (SELECT 1 FROM unnest(p.proconfig) AS c(item)
                       WHERE lower(split_part(c.item, '=', 1)) IN ($2, $3)) AS sets_scope,
              p.proleakproof AS leakproof
         FROM pg_proc p JOIN pg_roles o ON o.oid = p.proowner
        WHERE p.oid IN (SELECT oid FROM reached)
     )
     SELECT 'routine' AS kind, j.oid::regprocedure::text AS name, pg_get_userbyid(p.proowner)::text AS owner,
            ARRAY(SELECT DISTINCT r.how FROM reached r WHERE r.oid = j.oid ORDER BY 1) AS paths,
            j.definer, j.sets_scope, j.leakproof
       FROM judged j JOIN pg_proc p ON p.oid = j.oid
      WHERE j.definer OR j.sets_scope OR j.leakproof
     UNION ALL
     SELECT 'mapping', m.srvname::text, CASE WHEN m.umuser = 0 THEN 'PUBLIC' ELSE m.usename::text END,
            ARRAY[]::text[], false, false, false
       FROM pg_user_mappings m
      WHERE m.umuser = 0 OR m.umuser IN (SELECT oid FROM reachable)`,
    [scope.maintenanceRole, scope.setting, scope.reasonSetting],
    'q.kind, q.name, q.owner',
  );
}
