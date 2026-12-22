import type { ChangeEdge } from '../types/change-edge.type';
import type { CodeEntrance } from '../types/code-entrance.type';
import type { EntranceFacts } from '../types/entrance-facts.type';
import { changeOrigins } from './change-origins';

/**
 * Every change that runs one of the routines, through foreign key actions, partitions, updatable views and rules too.
 *
 * A foreign key action runs as the owner of the referencing table, and for it FORCE ROW LEVEL SECURITY is off: a
 * BEFORE trigger it fires inherits both. An AFTER trigger runs when the action is over: with FORCE, as the role of the
 * session below Postgres 18 and as the table owner since 18.
 */
export function codeEntrances(
  edges: ReadonlyMap<string, readonly ChangeEdge[]>,
  facts: readonly EntranceFacts[],
): CodeEntrance[] {
  return facts.flatMap((fact) =>
    changeOrigins(
      edges,
      { relation: fact.relation, event: fact.event, columns: fact.columns },
      { ownRows: !fact.per_row && fact.event !== 'TRUNCATE' },
    ).map((origin) => ({
      relation: origin.relation,
      event: origin.event,
      columns: origin.columns,
      path: origin.path,
      routine: fact.routine,
      how: fact.how,
      owner: origin.key !== null && (fact.before || fact.owner_after) ? origin.key.owner : null,
      unforced: origin.key !== null && fact.before,
    })),
  );
}
