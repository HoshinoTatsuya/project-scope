import { SERVER_FILE_FUNCTIONS } from '../constants/server-file-functions.constant';
import { SERVER_FILE_ROLES } from '../constants/server-file-roles.constant';
import type { CodeRoleFacts } from '../types/code-role-facts.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';
import { textArrayLiteral } from './text-array-literal';

/**
 * What the roles under which code with owner rights runs can do past the scope policies.
 *
 * INSERT alone into a relation without protection is not among it: the owner of an audit trigger function needs it,
 * and it shows nobody the rows of another scope.
 */
export async function codeRoleFacts(
  session: ScopeCatalogSession,
  scope: ProjectScope,
  roles: readonly string[],
  guarded: readonly string[],
  exposed: readonly string[],
): Promise<CodeRoleFacts[]> {
  return factRows<CodeRoleFacts>(
    session,
    `WITH reachable AS MATERIALIZED (${reachableRolesSql()})
     SELECT o.oid::text AS oid, o.rolname::text AS name,
            (o.rolsuper OR o.rolbypassrls OR EXISTS (
               SELECT 1 FROM pg_roles m
                WHERE (m.rolsuper OR m.rolbypassrls OR m.rolname = $1) AND pg_has_role(o.oid, m.oid, 'MEMBER'))) AS bypass,
            o.oid IN (SELECT oid FROM reachable) AS reachable,
            (EXISTS (SELECT 1 FROM pg_roles m WHERE m.rolname = ANY($7::text[]) AND pg_has_role(o.oid, m.oid, 'MEMBER'))
             OR EXISTS (SELECT 1 FROM pg_proc p
                         WHERE p.pronamespace = 'pg_catalog'::regnamespace AND p.proname = ANY($8::text[])
                           AND has_function_privilege(o.oid, p.oid, 'EXECUTE'))) AS files,
            COALESCE((SELECT json_agg(json_build_object('relation', p.polrelid::text, 'name', p.polname::text)
                                      ORDER BY p.polrelid::regclass::text, p.polname)
                        FROM pg_policy p
                       WHERE p.polrelid = ANY($3::oid[]) AND p.polpermissive
                         AND p.polname <> $5 AND NOT ($1::text IS NOT NULL AND p.polname = $6)
                         AND EXISTS (SELECT 1 FROM unnest(p.polroles) AS r(oid) WHERE r.oid <> 0 AND pg_has_role(o.oid, r.oid, 'USAGE'))
                         AND NOT (COALESCE(pg_get_expr(p.polqual, p.polrelid), 'false') = 'false'
                                  AND COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), 'false') = 'false'
                                  AND (p.polqual IS NOT NULL OR p.polwithcheck IS NOT NULL))), '[]') AS policies,
            ARRAY(SELECT g.oid::text FROM unnest($3::oid[]) AS g(oid) WHERE has_table_privilege(o.oid, g.oid, 'TRUNCATE')) AS truncate,
            ARRAY(SELECT c.oid::text FROM pg_class c WHERE c.oid = ANY($3::oid[]) AND pg_has_role(o.oid, c.relowner, 'USAGE')) AS owns,
            ARRAY(SELECT e.oid::text FROM unnest($4::oid[]) AS e(oid)
                   WHERE has_table_privilege(o.oid, e.oid, 'SELECT,UPDATE,DELETE,TRUNCATE')
                      OR has_any_column_privilege(o.oid, e.oid, 'SELECT,UPDATE')) AS exposed,
            ARRAY(SELECT p.oid::text FROM pg_proc p
                   WHERE p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
                     AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
                     AND has_function_privilege(o.oid, p.oid, 'EXECUTE')) AS execute
       FROM pg_roles o WHERE o.oid = ANY($2::oid[])`,
    [
      scope.maintenanceRole,
      textArrayLiteral([...new Set(roles)]),
      textArrayLiteral(guarded),
      textArrayLiteral(exposed),
      scope.policyName,
      scope.maintenancePolicyName,
      textArrayLiteral(SERVER_FILE_ROLES),
      textArrayLiteral(SERVER_FILE_FUNCTIONS),
    ],
    'q.name',
  );
}
