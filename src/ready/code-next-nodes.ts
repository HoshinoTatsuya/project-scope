import { ANY_STATEMENT } from '../constants/any-statement.constant';
import type { CodeEntrance } from '../types/code-entrance.type';
import type { CodeMap } from '../types/code-map.type';
import type { CodeNode } from '../types/code-node.type';
import { mayChange } from './may-change';

/**
 * Where the code goes next: the routines its body names and its role may execute, and the triggers and view functions
 * behind the relations it names and may change or read. The code of an opaque body goes through one shared node per
 * role, "any statement": without it a few hundred functions with dynamic SQL would give a quadratic graph.
 */
export function codeNextNodes(map: CodeMap, node: CodeNode): CodeNode[] {
  const under = (routine: string, owner: string | null, unforced: boolean): CodeNode | null => {
    const code = map.code.get(routine);
    return code === undefined
      ? null
      : { routine, role: code.definer ? code.owner : (owner ?? node.role), unforced };
  };
  const role = map.roles.get(node.role);
  const executes = (routine: string): boolean =>
    map.code.get(routine)?.everyone === true || role?.execute.includes(routine) === true;
  // EXECUTE on a trigger function is not checked when it fires.
  const enter = (entrance: CodeEntrance): CodeNode | null =>
    mayChange(map.rights, node.role, entrance) && (entrance.how === 'trigger' || executes(entrance.routine))
      ? under(entrance.routine, entrance.owner, node.unforced || entrance.unforced)
      : null;
  const present = (list: readonly (CodeNode | null)[]): CodeNode[] =>
    list.filter((next): next is CodeNode => next !== null);
  if (node.routine === ANY_STATEMENT) {
    // An invoker function adds nothing here: whatever it does, any statement under the role does too.
    const definers = [...map.code.values()].filter((code) => code.definer && executes(code.oid));
    return present([
      ...definers.map((code) => under(code.oid, null, node.unforced)),
      ...map.entrances.map(enter),
    ]);
  }
  const code = map.code.get(node.routine);
  if (code === undefined) {
    return [];
  }
  if (code.opaque) {
    return [{ ...node, routine: ANY_STATEMENT }];
  }
  const names = new Set(code.names);
  return present([
    ...code.calls.filter(executes).map((routine) => under(routine, null, node.unforced)),
    ...map.entrances.filter((entrance) => names.has(entrance.relation)).map(enter),
  ]);
}
