import { SERVER_FILE_FUNCTIONS } from '../constants/server-file-functions.constant';
import type { CodeMap } from '../types/code-map.type';
import type { CodeNode } from '../types/code-node.type';
import type { DefinerCause } from '../types/definer-cause.type';
import { mayChange } from './may-change';

/**
 * Why the body of one routine, run under one role, gets past the scope policies; null when it does not. The right of
 * the role is not enough: the body has to name the relation (or be opaque), and for TRUNCATE, files and a cascade to
 * hold the verb (or hide it). What a role the session can use may do by itself is judged by the other checks, so for
 * such a role only `bypass` and `unforced` count.
 */
export function codeNodeCause(map: CodeMap, node: CodeNode): Omit<DefinerCause, 'via'> | null {
  const routine = map.code.get(node.routine);
  const role = map.roles.get(node.role);
  if (routine === undefined || role === undefined) {
    return null;
  }
  const words = new Set(routine.names);
  const names = (relation: string): boolean =>
    routine.opaque || [...(map.aliases.get(relation) ?? [relation])].some((alias) => words.has(alias));
  const namesTable = (relation: string): boolean =>
    names(relation) || routine.names.some((name) => map.derived.has(name));
  const has = (...verbs: string[]): boolean =>
    routine.verbless || routine.verbs.some((verb) => verbs.includes(verb));
  const display = (relation: string): string => map.display.get(relation) ?? relation;
  const cause = (kind: DefinerCause['kind'], object: string | null): Omit<DefinerCause, 'via'> => ({
    kind,
    role: role.name,
    object,
  });
  if (role.bypass) {
    return cause('bypass', null);
  }
  if (node.unforced) {
    const table = role.owns.find(namesTable);
    if (table !== undefined) {
      return cause('unforced', display(table));
    }
  }
  if (role.reachable) {
    return null;
  }
  const policy = role.policies.find((own) => namesTable(own.relation));
  if (policy !== undefined) {
    return cause('policy', `${policy.name} on ${display(policy.relation)}`);
  }
  const relation = role.exposed.find(names);
  if (relation !== undefined) {
    return cause('relation', display(relation));
  }
  if (has('truncate')) {
    // TRUNCATE … CASCADE reaches the tables that reference the named one.
    const table = role.truncate.find((own) => namesTable(own) || routine.verbs.includes('cascade'));
    if (table !== undefined) {
      return cause('truncate', display(table));
    }
  }
  if (role.files && has('copy', ...SERVER_FILE_FUNCTIONS)) {
    return cause('files', null);
  }
  const cascade = map.cascades.find(
    (origin) =>
      names(origin.relation) &&
      has(...(origin.event === 'DELETE' ? ['delete', 'merge'] : ['update', 'merge'])) &&
      mayChange(map.rights, role.oid, origin),
  );
  return cascade === undefined ? null : cause('cascade', cascade.path.map(display).join(' → '));
}
