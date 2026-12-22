import type { CodeMap } from '../types/code-map.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { RelationFacts } from '../types/relation-facts.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import { changeEdges } from './change-edges';
import { changeRights } from './change-rights';
import { codeEntrances } from './code-entrances';
import { codeFacts } from './code-facts';
import { codeRoleFacts } from './code-role-facts';
import { edgesByTarget } from './edges-by-target';
import { entranceFacts } from './entrance-facts';
import { isSecurityInvoker } from './is-security-invoker';
import { relationAliases } from './relation-aliases';
import { relationNames } from './relation-names';
import { sharedCascades } from './shared-cascades';

/** Reads from the catalog everything the walk over code with owner rights needs (`codeWalk`). */
export async function codeMap(
  session: ScopeCatalogSession,
  scope: ProjectScope,
  relations: readonly RelationFacts[],
): Promise<CodeMap> {
  const oids = (list: readonly RelationFacts[]): string[] => list.map((relation) => relation.oid);
  const guarded = oids(relations.filter((relation) => relation.listed !== null || relation.root !== null));
  // Relations over scope data without protection: `catalogProblems` judges those the session itself may read.
  const exposed = oids(
    relations.filter(
      (relation) =>
        relation.listed === null &&
        relation.root === null &&
        !(relation.kind === 'v' && (isSecurityInvoker(relation.invoker) || relation.session_owned === true)),
    ),
  );
  const edges = await changeEdges(session);
  const byTarget = edgesByTarget(edges);
  const entrances = codeEntrances(byTarget, await entranceFacts(session));
  const cascades = sharedCascades(byTarget, guarded);
  const aliases = relationAliases(relations, edges);
  const changed = [...entrances, ...cascades].flatMap((point) => [point.relation, ...point.path]);
  const code = await codeFacts(session, scope, [
    ...oids(relations),
    ...changed,
    ...[...aliases.values()].flatMap((names) => [...names]),
  ]);
  const owners = [
    ...code.filter((routine) => routine.definer).map((routine) => routine.owner),
    ...entrances.flatMap((entrance) => (entrance.owner === null ? [] : [entrance.owner])),
  ];
  const roles = await codeRoleFacts(session, scope, owners, guarded, exposed);
  return {
    code: new Map(code.map((routine) => [routine.oid, routine])),
    roles: new Map(roles.map((role) => [role.oid, role])),
    entrances,
    rights: await changeRights(
      session,
      [...entrances, ...cascades].map((point) => point.relation),
      owners,
    ),
    cascades,
    aliases,
    derived: new Set(
      relations
        .filter((relation) => relation.kind === 'v' || relation.kind === 'm' || relation.ancestor)
        .map((relation) => relation.oid),
    ),
    display: await relationNames(session, [...oids(relations), ...changed]),
  };
}
