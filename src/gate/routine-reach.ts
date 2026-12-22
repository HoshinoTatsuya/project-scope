import type { RoutineFacts } from '../types/routine-facts.type';

/**
 * Whether a routine touches the scope data — by itself (`touches`) or through the routines it leads to (`next`: the
 * ones whose names occur in its text, in any order of creation, and the functions of the triggers it fires). The
 * answer is the first routine of the chain that touches the scope, reads server files or whose body cannot be read
 * (`opaque`: "cannot determine" is the same as "touches"); null — none.
 * A call names no overload: every one of the name is followed, an extra edge makes the answer stricter, not softer.
 */
export function routineReach(
  routines: ReadonlyMap<string, readonly RoutineFacts[]>,
  name: string,
  routine: RoutineFacts,
  next: (routine: RoutineFacts) => readonly string[],
  touches: (routine: RoutineFacts) => boolean,
  seen: Set<RoutineFacts> = new Set(),
): { readonly via: string; readonly how: 'scope' | 'files' | 'opaque' } | null {
  if (seen.has(routine)) {
    return null;
  }
  seen.add(routine);
  const how = touches(routine) ? 'scope' : routine.readsFiles ? 'files' : routine.opaque ? 'opaque' : null;
  if (how !== null) {
    return { via: name, how };
  }
  for (const called of next(routine)) {
    for (const overload of routines.get(called) ?? []) {
      const found = routineReach(routines, called, overload, next, touches, seen);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}
