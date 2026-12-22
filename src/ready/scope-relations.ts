import { splitTableName } from '../scope/split-table-name';
import type { ProjectScope } from '../types/project-scope.type';
import type { RelationFacts } from '../types/relation-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';
import { textArrayLiteral } from './text-array-literal';

/**
 * One pass over the catalog: ALL relations that concern the scope, not
 * only those named in the list:
 * - the listed tables (of any kind — a non-table in the list is a refusal too);
 * - their partitions and children (`pg_inherits`, all levels): a query directly to them
 *   passes their own policies, not the parent's;
 * - any relation with the scope column (a regular, partitioned, foreign
 *   table, a view, a materialized one) in any schema except the system
 *   and temporary ones: a table created bypassing the list (`DO $$ … EXECUTE`, by hand)
 *   would otherwise stay invisible;
 * - views and materialized views built over all
 *   of this (recursively, through the `_RETURN` rule in `pg_depend`), even without the scope
 *   column: an aggregate over all scopes is data leaking too;
 * - inheritance ANCESTORS of the listed tables and their partitions (`pg_inherits` upwards):
 *   a query to an ancestor reads and changes the rows of the children by the policies of the ANCESTOR, and
 *   TRUNCATE of the ancestor checks the privileges only on it.
 *
 * The privileges are for EACH role whose rights the session can use
 * (`reachableRolesSql`: inheritance or `SET ROLE` from `current_user` and
 * `session_user`; a membership without INHERIT gives privileges after `SET ROLE`). A data
 * privilege is reading or writing rows, table-wide or on separate columns
 * (`GRANT SELECT (column)`); REFERENCES and TRIGGER do not hand out rows (the key
 * existence oracle and the trigger are the same as for the owner of a scope table, see the
 * README). "Inaccessible" means proven: none of these roles has any
 * privilege on rows.
 */
export async function scopeRelations(
  session: ScopeCatalogSession,
  scope: ProjectScope,
): Promise<RelationFacts[]> {
  const parts = scope.tables.map(splitTableName);
  return factRows<RelationFacts>(
    session,
    `WITH RECURSIVE
     listed AS (
       SELECT c.oid, l.label
         FROM unnest($2::text[], $3::text[], $4::text[]) AS l(nsp, rel, label)
         JOIN pg_namespace n ON n.nspname = l.nsp
         JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = l.rel
     ),
     tree AS (
       SELECT l.oid, l.label, false AS descendant FROM listed l
       UNION
       SELECT i.inhrelid, t.label, true FROM pg_inherits i JOIN tree t ON i.inhparent = t.oid
     ),
     columned AS (
       SELECT a.attrelid AS oid FROM pg_attribute a WHERE a.attname = $1 AND a.attnum > 0 AND NOT a.attisdropped
     ),
     ancestors AS (
       SELECT i.inhparent AS oid FROM pg_inherits i JOIN tree t ON i.inhrelid = t.oid
       UNION
       SELECT i.inhparent FROM pg_inherits i JOIN ancestors a ON i.inhrelid = a.oid
     ),
     reachable AS (${reachableRolesSql()}),
     base AS (
       SELECT oid FROM tree
       UNION
       SELECT oid FROM columned
       UNION
       SELECT oid FROM ancestors
     ),
     derived AS (
       SELECT oid FROM base
       UNION
       SELECT r.ev_class
         FROM derived x
         JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = x.oid
                         AND d.classid = 'pg_rewrite'::regclass
         JOIN pg_rewrite r ON r.oid = d.objid AND r.rulename = '_RETURN'
     )
     SELECT c.oid::text AS oid, c.oid::regclass::text AS display, c.relkind::text AS kind,
            (SELECT l.label FROM listed l WHERE l.oid = c.oid) AS listed,
            (SELECT min(t.label) FROM tree t WHERE t.oid = c.oid AND t.descendant) AS root,
            c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
            (pg_has_role(current_user, c.relowner, 'MEMBER') OR pg_has_role(session_user, c.relowner, 'MEMBER')) AS owned,
            (c.oid IN (SELECT oid FROM ancestors) AND c.oid NOT IN (SELECT oid FROM tree)) AS ancestor,
            c.relowner IN (SELECT oid FROM pg_roles WHERE rolname IN (current_user, session_user)) AS session_owned,
            (SELECT a.atttypid::regtype::text FROM pg_attribute a
              WHERE a.attrelid = c.oid AND a.attname = $1 AND a.attnum > 0 AND NOT a.attisdropped) AS column_type,
            (SELECT co.collisdeterministic FROM pg_attribute a JOIN pg_collation co ON co.oid = a.attcollation
              WHERE a.attrelid = c.oid AND a.attname = $1 AND a.attnum > 0 AND NOT a.attisdropped) AS deterministic,
            COALESCE((SELECT o.option_value FROM pg_options_to_table(c.reloptions) o
                       WHERE o.option_name = 'security_invoker'), '') AS invoker,
            ARRAY(SELECT DISTINCT d.refobjid::text FROM pg_rewrite r
                    JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
                                    AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> r.ev_class
                   WHERE r.ev_class = c.oid AND r.rulename = '_RETURN' ORDER BY 1) AS reads,
            EXISTS (SELECT 1 FROM reachable x WHERE has_table_privilege(x.oid, c.oid, 'TRUNCATE')) AS truncate,
            EXISTS (SELECT 1 FROM reachable x
                     WHERE has_table_privilege(x.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
                        OR has_any_column_privilege(x.oid, c.oid, 'SELECT,INSERT,UPDATE')) AS accessible
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid IN (SELECT oid FROM derived)
        AND (c.relkind IN ('r', 'p', 'm', 'v', 'f') OR c.oid IN (SELECT oid FROM listed))
        AND c.relpersistence <> 't'
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg\\_toast%'`,
    [
      scope.column,
      textArrayLiteral(parts.map((part) => part.schema)),
      textArrayLiteral(parts.map((part) => part.name)),
      textArrayLiteral(scope.tables),
    ],
    'q.display',
  );
}
