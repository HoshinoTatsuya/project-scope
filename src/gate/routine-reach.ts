import type { RoutineFacts } from '../types/routine-facts.type';

/**
 * Whether a routine touches the scope data — by itself or through routines
 * whose names occur in its text (in any order of creation). The answer is
 * the first routine of the chain that touches the scope or whose body cannot
 * be read (`opaque`: "cannot determine" is the same as "touches"); null — none.
 * Overloads are not distinguished: an extra edge makes the answer stricter, not softer.
 */
export function routineReach(
  routines: ReadonlyMap<string, RoutineFacts>,
  name: string,
  seen: Set<string> = new Set(),
): { via: string; opaque: boolean } | null {
  const routine = routines.get(name);
  if (routine === undefined || seen.has(name)) {
    return null;
  }
  seen.add(name);
  if (routine.touchesScope || routine.opaque) {
    return { via: name, opaque: !routine.touchesScope };
  }
  for (const called of routine.names) {
    const found = routineReach(routines, called, seen);
    if (found !== null) {
      return found;
    }
  }
  return null;
}
