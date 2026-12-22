import type { ChangeEdge } from '../types/change-edge.type';
import type { RelationFacts } from '../types/relation-facts.type';
import { isSecurityInvoker } from './is-security-invoker';

/**
 * For each relation the set of names that mean a query to it under the rights of the caller: the relation itself and
 * the views with `security_invoker` over it, over such views too. A view with the rights of its owner is a relation
 * of its own.
 */
export function relationAliases(
  relations: readonly RelationFacts[],
  edges: readonly ChangeEdge[],
): Map<string, Set<string>> {
  const over = new Map<string, Set<string>>();
  const add = (base: string, view: string): void => {
    over.set(base, (over.get(base) ?? new Set<string>()).add(view));
  };
  for (const relation of relations) {
    if (relation.kind === 'v' && isSecurityInvoker(relation.invoker)) {
      for (const base of relation.reads) {
        add(base, relation.oid);
      }
    }
  }
  for (const edge of edges) {
    if (edge.caller) {
      add(edge.target, edge.source);
    }
  }
  const aliases = new Map<string, Set<string>>();
  for (const base of over.keys()) {
    const names = new Set([base]);
    // A Set visits what is added during the iteration.
    for (const name of names) {
      for (const view of over.get(name) ?? []) {
        names.add(view);
      }
    }
    aliases.set(base, names);
  }
  return aliases;
}
