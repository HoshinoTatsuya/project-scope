import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { SharedCascadeFacts } from '../types/shared-cascade-facts.type';
import { changeEdges } from './change-edges';
import { changeRights } from './change-rights';
import { edgesByTarget } from './edges-by-target';
import { mayChange } from './may-change';
import { relationNames } from './relation-names';
import { sharedCascades } from './shared-cascades';

/**
 * Shared tables, views over them and partitioned roots (outside `oids`) from which a foreign key action reaches the
 * relations `oids` (`sharedCascades`), when a role whose rights the session can use may start it. For UPDATE the right
 * has to cover a column the key references: with `GRANT UPDATE (title)` the key does not change. (A BEFORE trigger of
 * the shared table that rewrites the key itself is not looked into.)
 */
export async function sharedCascadeFacts(
  session: ScopeCatalogSession,
  oids: readonly string[],
): Promise<SharedCascadeFacts[]> {
  const cascades = sharedCascades(edgesByTarget(await changeEdges(session)), oids);
  if (cascades.length === 0) {
    return [];
  }
  const rights = await changeRights(
    session,
    cascades.map((cascade) => cascade.relation),
    [],
  );
  const started = cascades.filter((cascade) => mayChange(rights, 'session', cascade));
  const names = await relationNames(
    session,
    started.flatMap((cascade) => cascade.path),
  );
  const display = (oid: string): string => names.get(oid) ?? oid;
  const facts = new Map<string, SharedCascadeFacts>();
  for (const cascade of started) {
    const chain = cascade.path.map(display).join(' → ');
    const name = cascade.key?.name ?? '';
    const id = JSON.stringify([name, chain]);
    const actions = [...new Set([...(facts.get(id)?.actions ?? []), cascade.event])].sort();
    facts.set(id, {
      name,
      child: display(cascade.path[cascade.path.length - 1] ?? ''),
      parent: display(cascade.relation),
      chain,
      actions,
    });
  }
  return [...facts.values()].sort((a, b) => (a.chain < b.chain ? -1 : a.chain > b.chain ? 1 : 0));
}
