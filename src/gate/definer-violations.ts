import type { RoutineFacts } from '../types/routine-facts.type';
import { routineReach } from './routine-reach';

/**
 * By the end of the history — SECURITY DEFINER routines that touch the scope
 * data by themselves or through OTHER routines and triggers of the migrations (`routineReach`), or whose body cannot
 * be read: dynamic SQL, a language other than sql and plpgsql. At the end, and not in the migration that creates
 * them: the table may become a scope table later, and a routine dropped later is not a way around.
 * `allowed`: the routines of `notScoped`; the ones that needed the entry are added to `used`.
 */
export function definerViolations(
  routines: ReadonlyMap<string, readonly RoutineFacts[]>,
  next: (routine: RoutineFacts) => readonly string[],
  touches: (routine: RoutineFacts) => boolean,
  allowed: Readonly<Record<string, string>>,
  used: Set<string>,
): string[] {
  const reasons = {
    opaque:
      'dynamic SQL or a body in a language the gate does not read: whether it touches the scope tables cannot be determined',
    files: 'it calls a function that reads server files, the files of tables among them, past RLS',
    scope:
      'it runs with the rights of its owner: the policies are applied to the owner, not to the caller, and an owner that bypasses them opens the rows of all scopes',
  };
  const violations: string[] = [];
  for (const [name, overloads] of routines) {
    for (const routine of overloads) {
      const found = routine.definer ? routineReach(routines, name, routine, next, touches) : null;
      if (found === null) {
        continue;
      }
      if (Object.hasOwn(allowed, name)) {
        used.add(name);
        continue;
      }
      const direct = found.via === name;
      violations.push(
        found.how !== 'scope'
          ? `${routine.file}: SECURITY DEFINER function ${name}${direct ? '' : ` calls ${found.via}`} — ${reasons[found.how]}`
          : direct
            ? `${routine.file}: a SECURITY DEFINER function over a scope table (${name}) — ${reasons.scope}`
            : `${routine.file}: SECURITY DEFINER function ${name} touches a scope table through ${found.via} — ${reasons.scope}`,
      );
    }
  }
  return violations;
}
