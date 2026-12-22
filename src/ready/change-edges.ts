import type { ChangeEdge } from '../types/change-edge.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';

/**
 * The steps by which a change of one relation becomes a change of another with rights that the role making it does
 * not need to have:
 * - a foreign key action (`ON DELETE | UPDATE CASCADE`, `SET NULL`, `SET DEFAULT`): it runs as the owner of the
 *   referencing table. A key that references a partitioned table has a copy per partition, and a change of the partition
 *   itself fires it; the copies on the partitions of the REFERENCING table are skipped: they are reached from it;
 * - a partition or a child: the rows of the parent are its rows (INSERT is routed only to partitions);
 * - an updatable view: it writes to its table with the rights of the view owner, so the owner has to have them; a view
 *   with `security_invoker` with the rights of the caller. Which of the relations the view reads is the one it writes
 *   to is not in the catalog, so it is all of them;
 * - a rewrite rule: its action runs with the rights of the owner of the relation. The verb is looked up in the action.
 * NOT ENFORCED keys (Postgres 18) do nothing; the column is absent below, hence `to_jsonb`.
 */
export async function changeEdges(session: ScopeCatalogSession): Promise<ChangeEdge[]> {
  const columns = (table: string, attnums: string): string =>
    `ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = ${table} AND a.attnum = ANY(${attnums}) ORDER BY a.attnum)`;
  return factRows<ChangeEdge>(
    session,
    `WITH RECURSIVE user_relations AS (
       SELECT c.oid, c.relkind, c.relowner, c.reloptions FROM pg_class c
        WHERE c.relkind IN ('r', 'p', 'v', 'f')
          AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
     ),
     reads AS (
       SELECT DISTINCT r.oid AS rule, r.ev_class, d.refobjid AS target
         FROM pg_rewrite r
         JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
                         AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> r.ev_class
        WHERE r.ev_class IN (SELECT oid FROM user_relations) AND d.refobjid IN (SELECT oid FROM user_relations)
     ),
     keys AS (
       SELECT con.oid, con.conname AS name, con.conrelid FROM pg_constraint con WHERE con.contype = 'f' AND con.conparentid = 0
       UNION ALL
       SELECT con.oid, k.name, con.conrelid
         FROM keys k JOIN pg_constraint con ON con.contype = 'f' AND con.conparentid = k.oid AND con.conrelid = k.conrelid
     )
     SELECT 'key' AS kind, k.name::text AS name, con.confrelid::text AS source, e.event AS source_event,
            CASE WHEN e.event = 'UPDATE' THEN ${columns('con.confrelid', 'con.confkey')} END AS source_columns,
            con.conrelid::text AS target, CASE WHEN e.event = 'DELETE' AND e.action = 'c' THEN 'DELETE' ELSE 'UPDATE' END AS target_event,
            CASE WHEN e.event = 'DELETE' AND e.action = 'c' THEN NULL
                 ELSE ${columns('con.conrelid', "CASE WHEN e.event = 'DELETE' THEN COALESCE(con.confdelsetcols, con.conkey) ELSE con.conkey END")}
            END AS target_columns, c.relowner::text AS target_owner, false AS caller
       FROM keys k JOIN pg_constraint con ON con.oid = k.oid JOIN pg_class c ON c.oid = con.conrelid
       CROSS JOIN LATERAL (VALUES ('DELETE', con.confdeltype::text), ('UPDATE', con.confupdtype::text)) AS e(event, action)
      WHERE COALESCE(to_jsonb(con) ->> 'conenforced', 'true') = 'true'
        AND e.action IN ('c', 'n', 'd')
     UNION ALL
     SELECT 'child', NULL, i.inhparent::text, e.event, NULL, i.inhrelid::text, e.event, NULL, c.relowner::text, false
       FROM pg_inherits i JOIN user_relations c ON c.oid = i.inhrelid JOIN user_relations p ON p.oid = i.inhparent
       CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS e(event)
      WHERE e.event <> 'INSERT' OR p.relkind = 'p'
     UNION ALL
     SELECT 'view', NULL, v.oid::text, e.event, NULL, d.target::text, e.event, NULL, c.relowner::text, i.invoker
       FROM user_relations v
       JOIN pg_rewrite r ON r.ev_class = v.oid AND r.rulename = '_RETURN'
       JOIN reads d ON d.rule = r.oid
       JOIN pg_class c ON c.oid = d.target
       CROSS JOIN LATERAL (SELECT COALESCE((SELECT o.option_value::boolean FROM pg_options_to_table(v.reloptions) o
                                             WHERE o.option_name = 'security_invoker'), false) AS invoker) i
       CROSS JOIN (VALUES ('INSERT', 8, 4), ('UPDATE', 4, 16), ('DELETE', 16, 8)) AS e(event, command, trigger)
      WHERE v.relkind = 'v' AND pg_relation_is_updatable(v.oid, false) & e.command <> 0
        AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v.oid AND t.tgtype & 64 <> 0 AND t.tgtype & e.trigger <> 0)
        AND (i.invoker OR CASE WHEN e.event = 'DELETE' THEN has_table_privilege(v.relowner, d.target, e.event)
                               ELSE has_any_column_privilege(v.relowner, d.target, e.event) END)
     UNION ALL
     SELECT 'rule', r.rulename::text, r.ev_class::text, CASE r.ev_type WHEN '2' THEN 'UPDATE' WHEN '3' THEN 'INSERT' ELSE 'DELETE' END,
            NULL, d.target::text, e.event, NULL, c.relowner::text, false
       FROM pg_rewrite r
       JOIN reads d ON d.rule = r.oid
       JOIN user_relations o ON o.oid = r.ev_class
       JOIN pg_class c ON c.oid = d.target
       CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) AS e(event)
      WHERE r.rulename <> '_RETURN' AND r.ev_enabled <> 'D' AND r.ev_type IN ('2', '3', '4')
        AND substring(pg_get_ruledef(r.oid) FROM ' DO (.*)$') ~* ('\\m' || e.event || '\\M')
        AND CASE WHEN e.event = 'DELETE' THEN has_table_privilege(o.relowner, d.target, e.event)
                 ELSE has_any_column_privilege(o.relowner, d.target, e.event) END`,
    [],
    'q.kind, q.source, q.target, q.name, q.source_event, q.target_event',
  );
}
