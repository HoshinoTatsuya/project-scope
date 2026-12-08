import type { PolicyFacts } from '../types/policy-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';
import { textArrayLiteral } from './text-array-literal';

/** The policies of relations in one query; "applies to the role" means to a role whose rights the session can use. */
export async function policyFacts(
  session: ScopeCatalogSession,
  oids: readonly string[],
): Promise<PolicyFacts[]> {
  return factRows<PolicyFacts>(
    session,
    `SELECT p.polrelid::text AS relation, p.polname::text AS name, p.polpermissive AS permissive,
            p.polcmd::text AS command,
            (0::oid = ANY(p.polroles) OR EXISTS (
               SELECT 1 FROM unnest(p.polroles) AS r(oid)
                WHERE r.oid IN (${reachableRolesSql()}))) AS applies,
            ARRAY(SELECT CASE WHEN r.oid = 0 THEN 'public' ELSE pg_get_userbyid(r.oid)::text END
                    FROM unnest(p.polroles) AS r(oid) ORDER BY 1) AS roles,
            pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS with_check
       FROM pg_policy p WHERE p.polrelid = ANY($1::oid[])`,
    [textArrayLiteral(oids)],
    'q.name',
  );
}
