import type { RoutineFacts } from '../types/routine-facts.type';
import { routineReach } from './routine-reach';

/**
 * By the end of the history — SECURITY DEFINER routines that touch the scope
 * data through OTHER routines of the migrations (`routineReach`) or whose body cannot
 * be read: dynamic SQL, a language other than sql and plpgsql. A direct touch is named
 * earlier, in its own migration (`reported`).
 */
export function definerViolations(routines: ReadonlyMap<string, RoutineFacts>): string[] {
  const opaque =
    'dynamic SQL or a body in a language the gate does not read: whether it touches the scope tables cannot be determined';
  const violations: string[] = [];
  for (const [name, routine] of routines) {
    if (!routine.definer || routine.reported) {
      continue;
    }
    const found = routineReach(routines, name);
    if (found === null) {
      continue;
    }
    violations.push(
      found.via === name
        ? `${routine.file}: SECURITY DEFINER function ${name} — ${opaque}`
        : found.opaque
          ? `${routine.file}: SECURITY DEFINER function ${name} calls ${found.via} — ${opaque}`
          : `${routine.file}: SECURITY DEFINER function ${name} touches a scope table through ${found.via} — it runs with the rights of the owner, who does not pass the policies`,
    );
  }
  return violations;
}
