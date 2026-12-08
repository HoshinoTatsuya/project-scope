import type { RuleFacts } from '../types/rule-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { textArrayLiteral } from './text-array-literal';

/** Rules (except the `_RETURN` of views) on the relations `oids` or referencing them. */
export async function ruleFacts(session: ScopeCatalogSession, oids: readonly string[]): Promise<RuleFacts[]> {
  return factRows<RuleFacts>(
    session,
    `SELECT DISTINCT r.rulename::text AS name, r.ev_class::regclass::text AS relation
       FROM pg_rewrite r
      WHERE r.rulename <> '_RETURN'
        AND (r.ev_class = ANY($1::oid[]) OR EXISTS (
              SELECT 1 FROM pg_depend d
               WHERE d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
                 AND d.refclassid = 'pg_class'::regclass AND d.refobjid = ANY($1::oid[])))`,
    [textArrayLiteral(oids)],
    'q.relation, q.name',
  );
}
