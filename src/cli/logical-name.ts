import type { ScopeProblem } from '../types/scope-problem.type';

/**
 * The database object of a finding (SARIF logical location): `schema.table` (the relation itself, the
 * partition for `root/partition`), `database` for code and mappings found in the database, `session`
 * for "could not determine", `role:<name>` for role findings.
 */
export function logicalName(problem: ScopeProblem, currentUser: string | null): string {
  if (problem.table !== null) {
    const parts = problem.table.split('/');
    const relation = (parts[parts.length - 1] ?? problem.table).replaceAll('"', '');
    return relation.includes('.') ? relation : `public.${relation}`;
  }
  if (
    ['security-definer', 'routine-sets-scope', 'leakproof-function', 'user-mapping'].includes(problem.code)
  ) {
    return 'database';
  }
  if (problem.code === 'undetermined') {
    return 'session';
  }
  return `role:${currentUser ?? 'session'}`;
}
