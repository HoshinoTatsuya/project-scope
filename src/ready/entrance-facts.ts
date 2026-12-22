import type { EntranceFacts } from '../types/entrance-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';

/**
 * What runs a routine without a call in the text of the query:
 * - the enabled triggers, an event of each per row; `UPDATE OF columns` fires on those only, but one of them that is
 *   generated also on a change of what it is computed from, so then on any;
 * - the functions in the queries of views, through views over views too. The role that reads the view needs EXECUTE
 *   on them, whoever owns the view, but the text that reads it does not show their names.
 */
export async function entranceFacts(session: ScopeCatalogSession): Promise<EntranceFacts[]> {
  return factRows<EntranceFacts>(
    session,
    `WITH RECURSIVE queries AS (
       SELECT r.oid AS rule, c.oid AS view
         FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class
        WHERE r.rulename = '_RETURN' AND c.relkind = 'v'
          AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
     ),
     called AS (
       SELECT q.view, p.oid AS routine
         FROM queries q
         JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = q.rule AND d.refclassid = 'pg_proc'::regclass
         JOIN pg_proc p ON p.oid = d.refobjid
        WHERE p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
       UNION
       SELECT q.view, x.routine
         FROM called x
         JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = x.view
         JOIN queries q ON q.rule = d.objid AND q.view <> x.view
     )
     SELECT 'trigger' AS how, t.tgrelid::text AS relation, e.event, t.tgfoid::text AS routine,
            CASE WHEN e.event = 'UPDATE' AND cardinality(t.tgattr::int2[]) > 0
                  AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.tgrelid AND a.attnum = ANY(t.tgattr::int2[]) AND a.attgenerated <> '')
                 THEN ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = t.tgrelid AND a.attnum = ANY(t.tgattr::int2[]) ORDER BY a.attnum)
            END AS columns,
            t.tgtype & 1 <> 0 AS per_row, t.tgtype & 2 <> 0 AS before,
            current_setting('server_version_num')::int >= 180000 AS owner_after
       FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
       CROSS JOIN (VALUES ('INSERT', 4), ('DELETE', 8), ('UPDATE', 16), ('TRUNCATE', 32)) AS e(event, bit)
      WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND t.tgtype & e.bit <> 0
        AND p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
     UNION
     SELECT 'view', x.view::text, 'SELECT', x.routine::text, NULL, true, false, false FROM called x`,
    [],
    'q.how, q.relation, q.event, q.routine',
  );
}
