import type { CodeEntrance } from '../types/code-entrance.type';
import type { CodeFacts } from '../types/code-facts.type';
import type { CodeNode } from '../types/code-node.type';
import type { DefinerCause } from '../types/definer-cause.type';
import type { OwnerRightsFacts } from '../types/owner-rights-facts.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { RelationFacts } from '../types/relation-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { codeMap } from './code-map';
import { codeNodeKey } from './code-node-key';
import { codeWalk } from './code-walk';
import { factRows } from './fact-rows';
import { mayChange } from './may-change';
import { reachableRolesSql } from './reachable-roles-sql';

/**
 * Code and access that run NOT with the session's rights and that the session can reach:
 * - functions and procedures outside `pg_catalog` and `information_schema` that the session
 *   role can execute (EXECUTE), that fire as a trigger on a change it can make, directly or through a foreign key
 *   action, a view, a partition or a rule, or as an event trigger
 *   (EXECUTE for a trigger is checked at CREATE TRIGGER, not at firing):
 *   - SECURITY DEFINER that leads past the scope policies (`DefinerCause`), by itself or through the routines,
 *     triggers and views it reaches under the rights it has at that point (`codeWalk`);
 *   - a trigger function that a foreign key action runs as the table owner without FORCE;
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
  relations: readonly RelationFacts[],
): Promise<OwnerRightsFacts[]> {
  const map = await codeMap(session, scope, relations);
  const reached = map.entrances.filter(
    (entrance) => entrance.how === 'trigger' && mayChange(map.rights, 'session', entrance),
  );
  const byRoutine = new Map<string, CodeEntrance[]>();
  for (const entrance of reached) {
    byRoutine.set(entrance.routine, [...(byRoutine.get(entrance.routine) ?? []), entrance]);
  }
  /** The nodes from which a routine starts: a trigger may start it both with FORCE and without. */
  const starts = (code: CodeFacts): { node: CodeNode; entrance: CodeEntrance | null }[] => {
    const own = code.definer
      ? [{ node: { routine: code.oid, role: code.owner, unforced: false }, entrance: null }]
      : [];
    return [
      ...own,
      ...(byRoutine.get(code.oid) ?? []).flatMap((entrance) => {
        const role = code.definer ? code.owner : entrance.owner;
        return role === null
          ? []
          : [{ node: { routine: code.oid, role, unforced: entrance.unforced }, entrance }];
      }),
    ];
  };
  const routines = [...map.code.values()]
    .map((code) => ({
      code,
      paths: [
        ...(code.event_trigger ? ['event-trigger'] : []),
        ...(code.execute ? ['execute'] : []),
        ...(byRoutine.has(code.oid) ? ['trigger'] : []),
      ].sort(),
    }))
    .filter((routine) => routine.paths.length > 0);
  const answers = codeWalk(
    map,
    routines.flatMap((routine) => starts(routine.code).map((start) => start.node)),
  );
  const facts: OwnerRightsFacts[] = [];
  for (const { code, paths } of routines) {
    const found = starts(code).flatMap((start): { cause: DefinerCause; entrance: CodeEntrance | null }[] => {
      const cause = answers.get(codeNodeKey(start.node));
      return cause === undefined ? [] : [{ cause, entrance: start.entrance }];
    })[0];
    if (found === undefined && !code.sets_scope && !code.leakproof) {
      continue;
    }
    facts.push({
      kind: 'routine',
      name: code.name,
      owner: code.owner_name,
      paths,
      definer: code.definer ? (found?.cause ?? null) : null,
      cascade:
        code.definer || found === undefined
          ? null
          : {
              cause: found.cause,
              chain: (found.entrance?.path ?? []).map((oid) => map.display.get(oid) ?? oid).join(' → '),
            },
      sets_scope: code.sets_scope,
      leakproof: code.leakproof,
    });
  }
  const mappings = await factRows<{ name: string; owner: string }>(
    session,
    `SELECT m.srvname::text AS name, CASE WHEN m.umuser = 0 THEN 'PUBLIC' ELSE m.usename::text END AS owner
       FROM pg_user_mappings m
      WHERE m.umuser = 0 OR m.umuser IN (${reachableRolesSql()})`,
    [],
    'q.name, q.owner',
  );
  return [
    ...mappings.map(
      (mapping): OwnerRightsFacts => ({
        kind: 'mapping',
        ...mapping,
        paths: [],
        definer: null,
        cascade: null,
        sets_scope: false,
        leakproof: false,
      }),
    ),
    ...facts,
  ];
}
