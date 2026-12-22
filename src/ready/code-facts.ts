import { CODE_VERBS } from '../constants/code-verbs.constant';
import { EXTENSION_QUERY_FUNCTIONS } from '../constants/extension-query-functions.constant';
import { QUERY_TEXT_FUNCTIONS } from '../constants/query-text-functions.constant';
import { SERVER_FILE_FUNCTIONS } from '../constants/server-file-functions.constant';
import type { CodeFacts } from '../types/code-facts.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { factRows } from './fact-rows';
import { reachableRolesSql } from './reachable-roles-sql';
import { textArrayLiteral } from './text-array-literal';

/**
 * The routines outside `pg_catalog` and `information_schema`, and what the body of each names: other routines and
 * `relations`. The body is not parsed: it is cut into whole words, and a word in a comment counts too. Names that are
 * not plain identifiers (`"order items"`) are looked up as substrings.
 *
 * - `opaque`: dynamic SQL, `U&"…"` names, a language other than sql and plpgsql: the body is taken to name everything.
 *   A C function of an extension is not: it runs no SQL, except for `EXTENSION_QUERY_FUNCTIONS`;
 * - `verbless`: the statement itself is not in the text (`EXECUTE query`, another language), as opposed to
 *   `EXECUTE format('DROP TABLE %I', …)`;
 * - an aggregate leads to its support functions.
 */
export async function codeFacts(
  session: ScopeCatalogSession,
  scope: ProjectScope,
  relations: readonly string[],
): Promise<CodeFacts[]> {
  // Everything of ASCII that cannot be inside an identifier; letters above ASCII can.
  const separators = '[\\s!-#%-/:-@[-^`{-~]+';
  return factRows<CodeFacts>(
    session,
    `WITH reachable AS MATERIALIZED (${reachableRolesSql()}),
     code AS MATERIALIZED (
       SELECT p.oid, p.proname::text AS name, p.proowner, p.prosecdef, p.proconfig, p.proleakproof, p.prokind,
              CASE WHEN l.lanname IN ('sql', 'plpgsql') THEN lower(COALESCE(pg_get_function_sqlbody(p.oid), p.prosrc)) END AS body,
              (l.lanname NOT IN ('sql', 'plpgsql') AND p.prokind <> 'a'
               AND NOT (l.lanname IN ('c', 'internal') AND p.proname !~* ('^(' || $5 || ')$')
                        AND EXISTS (SELECT 1 FROM pg_depend d
                                     WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'))) AS unreadable
         FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        WHERE p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
     ),
     words AS MATERIALIZED (
       SELECT DISTINCT c.oid, w.word FROM code c CROSS JOIN LATERAL regexp_split_to_table(c.body, $7) AS w(word)
        WHERE w.word <> ''
       UNION
       SELECT DISTINCT c.oid, w.word FROM code c CROSS JOIN LATERAL regexp_split_to_table(c.body, $8) AS w(word)
        WHERE strpos(c.body, '$') > 0 AND w.word <> ''
     ),
     targets AS MATERIALIZED (
       SELECT c.oid, 'routine' AS kind, lower(c.name) AS name FROM code c
       UNION ALL
       SELECT r.oid, 'relation', lower(r.relname::text) FROM pg_class r WHERE r.oid = ANY($1::oid[])
     ),
     named AS MATERIALIZED (
       SELECT w.oid, t.kind, t.oid AS target FROM words w JOIN targets t ON t.name = w.word
       UNION
       SELECT c.oid, t.kind, t.oid FROM code c JOIN targets t ON t.name ~ $7 AND strpos(c.body, t.name) > 0
       UNION
       SELECT a.aggfnoid::oid, 'routine', s.oid
         FROM pg_aggregate a
         CROSS JOIN LATERAL (VALUES (a.aggtransfn::oid), (a.aggfinalfn::oid), (a.aggcombinefn::oid), (a.aggserialfn::oid),
                                    (a.aggdeserialfn::oid), (a.aggmtransfn::oid), (a.aggminvtransfn::oid), (a.aggmfinalfn::oid)) AS s(oid)
        WHERE a.aggfnoid::oid IN (SELECT oid FROM code) AND s.oid IN (SELECT oid FROM code)
     ),
     lists AS MATERIALIZED (
       SELECT n.oid, array_agg(DISTINCT n.target::text) FILTER (WHERE n.kind = 'routine') AS calls,
              array_agg(DISTINCT n.target::text) FILTER (WHERE n.kind = 'relation') AS names
         FROM named n GROUP BY n.oid
     ),
     verbs AS MATERIALIZED (
       SELECT w.oid, array_agg(DISTINCT w.word) AS list FROM words w WHERE w.word = ANY($4::text[]) GROUP BY w.oid
     )
     SELECT c.oid::text AS oid, c.oid::regprocedure::text AS name, c.proowner::text AS owner,
            pg_get_userbyid(c.proowner)::text AS owner_name, c.prosecdef AS definer,
            EXISTS (SELECT 1 FROM reachable x WHERE has_function_privilege(x.oid, c.oid, 'EXECUTE')) AS execute,
            has_function_privilege('public', c.oid, 'EXECUTE') AS everyone,
            EXISTS (SELECT 1 FROM pg_event_trigger e WHERE e.evtfoid = c.oid AND e.evtenabled <> 'D') AS event_trigger,
            c.unreadable OR COALESCE(c.body ~ ('\\m(execute|' || $6 || ')\\M') OR strpos(c.body, 'u&"') > 0, false) AS opaque,
            c.unreadable OR COALESCE(
              (SELECT count(*) FROM regexp_matches(c.body, '\\mexecute\\M', 'g'))
              > (SELECT count(*) FROM regexp_matches(c.body, '\\mexecute\\s+((format\\s*\\(\\s*)?(e?''|\\$[a-z_]*\\$)(?!\\s*%)|(function|procedure|on)\\M)', 'g')),
              false) AS verbless,
            COALESCE((SELECT v.list FROM verbs v WHERE v.oid = c.oid), '{}') AS verbs,
            COALESCE((SELECT n.calls FROM lists n WHERE n.oid = c.oid), '{}') AS calls,
            COALESCE((SELECT n.names FROM lists n WHERE n.oid = c.oid), '{}') AS names,
            EXISTS (SELECT 1 FROM unnest(c.proconfig) AS s(item)
                     WHERE lower(split_part(s.item, '=', 1)) IN ($2, $3)) AS sets_scope,
            c.proleakproof AS leakproof
       FROM code c`,
    [
      textArrayLiteral([...new Set(relations)]),
      scope.setting,
      scope.reasonSetting,
      textArrayLiteral([...CODE_VERBS, ...SERVER_FILE_FUNCTIONS]),
      EXTENSION_QUERY_FUNCTIONS.join('|'),
      QUERY_TEXT_FUNCTIONS.join('|'),
      separators,
      separators.replace('!-#%-/', '!-/'),
    ],
    'q.name, q.oid',
  );
}
